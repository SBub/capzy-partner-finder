/**
 * Background work, against the LOCAL database: whatever is lost on the way, the work is done in the end,
 * and never twice. Every firm is made up (TEST), every script version is below zero on a line of its own,
 * every sweep names that line, and the job runner and the model are stand-ins (tests/setup/run-now.ts).
 */
import { randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { notifyDueWork, sendDueWork, type DueEvent, type SendEvents } from "@/lib/background/due";
import { sweep } from "@/lib/background/sweep";
import { db, must } from "@/lib/db";
import type { ModelClient } from "@/lib/extract/model";
import { analyseTranscript } from "@/lib/learning/analyse";
import { simulateGroup, simulationProgress } from "@/lib/learning/group";
import type { LearningDeps } from "@/lib/learning/llm";
import { openProposals, runSuggestionCheck } from "@/lib/learning/proposals";
import type { Steps } from "@/lib/learning/steps";
import { handleTranscriptWebhook, signWebhook } from "@/lib/learning/webhook";
import { SCRIPT_V1 } from "@/lib/playbook";
import { assertLocalDatabase, cleanUp, makeFirm } from "./helpers";
import { ownerInsert, ownerQuiet, ownerUpdate } from "./setup/owner";
import { runDueWork, runNow, workerNow } from "./setup/run-now";

const LEAD = { name: "TEST Lead", role: "sales_lead" as const };
const groupIds: string[] = [];

beforeAll(() => {
  assertLocalDatabase();
  if (!process.env.WEBHOOK_SECRET) process.env.WEBHOOK_SECRET = "test-only-secret";
  // The sweeper logs one line each time, and a request logs a runner that is down.
  for (const level of ["info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterAll(async () => {
  vi.restoreAllMocks();
  for (const id of groupIds) ownerQuiet(`delete from public.firm_group where id = '${id}'`);
  await cleanUp();
});

type Line = { name: string; base: number };
function makeLine(): Line {
  const line = {
    name: `test-${randomUUID().slice(0, 8)}`,
    base: -randomInt(1_000_000, 2_000_000_000),
  };
  ownerInsert("script_version", {
    version: line.base,
    line: line.name,
    content: SCRIPT_V1,
    change_summary: "TEST line",
    approved_by: "TEST",
  });
  return line;
}

const QUOTE = "allowed to take commission";
const down: SendEvents = async () => {
  throw new Error("TEST runner is down");
};
/** Reports the one doubt of the made-up conversation, and counts how often it was asked. */
function analyst(): ModelClient & { asked: number } {
  const model = Object.assign(
    async () => {
      model.asked++;
      return {
        ok: true as const,
        text: JSON.stringify({
          doubts: [
            { type: "commission_allowed", quote: QUOTE, line: 2, after_step: "", answered: false },
          ],
        }),
      };
    },
    { asked: 0 },
  );
  return model;
}
const failing: ModelClient = async () => ({ ok: false, reason: "TEST outage" });

async function startCall(line: Line): Promise<string> {
  return must(
    await db().rpc("start_call", {
      p_firm_id: (await makeFirm()).id,
      p_actor: "TEST Person A",
      p_script_version: line.base,
      p_number_checked: true,
      p_recording: "agreed",
      p_is_simulated: true,
    }),
  ) as string;
}
async function deliver(
  callId: string,
  send: SendEvents = down,
  eventId = `test-${randomUUID()}`,
): Promise<string> {
  const rawBody = JSON.stringify({
    event_id: eventId,
    call_id: callId,
    occurred_at: new Date().toISOString(),
    source: "test",
    transcript: [
      { speaker: "Salesperson", text: "We do the paperwork.", step: "offer" },
      { speaker: "TEST Made-up Accountant", text: `I'm not sure I'm even ${QUOTE}.` },
    ],
  });
  const signed = signWebhook(rawBody, process.env.WEBHOOK_SECRET!);
  const answer = await handleTranscriptWebhook({ rawBody, ...signed }, (id) =>
    notifyDueWork(id, send),
  );
  expect(answer.httpStatus).toBe(200);
  return answer.body.status;
}
async function storedCall(line: Line): Promise<string> {
  const callId = await startCall(line);
  expect(await deliver(callId)).toBe("stored");
  return callId;
}
const statusOf = async (callId: string) =>
  (
    must(await db().from("call_transcript").select("status").eq("call_id", callId).single()) as {
      status: string;
    }
  ).status;
const doubtsOf = async (callId: string) =>
  must(await db().from("call_doubt").select("id").eq("call_id", callId)) as { id: string }[];
async function openCheck(line: Line): Promise<string> {
  const row = must(
    await db()
      .from("suggestion_check")
      .select("id")
      .eq("script_version", line.base)
      .is("done_at", null)
      .single(),
  ) as { id: string };
  return row.id;
}

describe("nothing is lost", () => {
  it("a transcript delivered while the runner is down is analysed after one sweep, with no page opened", async () => {
    const line = makeLine();
    const deps: LearningDeps = { line: line.name, models: { analyse: analyst() } };
    const callId = await storedCall(line);
    expect(await statusOf(callId)).toBe("received");
    await sweep({ line: line.name, send: workerNow(deps) });
    expect(await statusOf(callId)).toBe("analysed");
    expect(await doubtsOf(callId)).toHaveLength(1);
  });

  it("an analysis whose event for the suggestion check was lost gets its check from the sweep", async () => {
    const line = makeLine();
    const deps: LearningDeps = { line: line.name, models: { analyse: analyst() } };
    for (let i = 0; i < 3; i++)
      expect(await analyseTranscript(await storedCall(line), runNow, deps)).toBe("analysed");
    expect(await openProposals({ line: line.name })).toEqual([]);
    await sweep({ line: line.name, send: workerNow(deps) });
    expect((await openProposals({ line: line.name })).map((p) => p.counts.callsRaised)).toEqual([
      3,
    ]);
    // Nothing is owed any more.
    expect(await sendDueWork({ line: line.name }, down)).toBe(0);
  });

  it("an analysis saved while a check is running is counted in the end, at whichever step it comes, 5 rounds", async () => {
    for (const moment of ["claim", "read", "word-commission_allowed", "counts", "finish"]) {
      const line = makeLine();
      const deps: LearningDeps = { line: line.name, models: { analyse: analyst() } };
      for (let i = 0; i < 3; i++) await analyseTranscript(await storedCall(line), runNow, deps);
      const late = await storedCall(line);
      const steps: Steps = {
        run: async (id, work) => {
          const result = await runNow.run(id, work);
          if (id === moment) expect(await analyseTranscript(late, runNow, deps)).toBe("analysed");
          return result;
        },
      };
      const outcome = await runSuggestionCheck(await openCheck(line), steps, deps);
      // After "finish" the check is closed, and the late analysis has opened a new one.
      expect(outcome, moment).toBe(moment === "finish" ? "done" : "open");
      await runDueWork({ line: line.name }, deps);
      expect(
        (await openProposals({ line: line.name })).map((p) => p.counts.callsRaised),
        moment,
      ).toEqual([4]);
    }
  }, 60_000);

  it("a run that died after its claim is sent again under a new id; one that died every time is set aside", async () => {
    const line = makeLine();
    const deps: LearningDeps = { line: line.name, models: { analyse: analyst() } };
    const callId = await storedCall(line);
    const dies: Steps = {
      run: async (id, work) => (id === "claim" ? runNow.run(id, work) : new Promise(() => {})),
    };
    const ids: string[] = [];
    const note: SendEvents = async (events) => ids.push(...events.map((e) => e.id));
    for (let i = 0; i < 3; i++) {
      await sweep({ line: line.name, send: note });
      void analyseTranscript(callId, dies, deps);
      await vi.waitFor(async () =>
        expect(await sendDueWork({ ref: callId }, async () => undefined)).toBe(0),
      );
      ownerUpdate(
        "call_transcript",
        { claimed_until: new Date(Date.now() - 1000).toISOString() },
        { call_id: callId },
      );
    }
    expect(new Set(ids).size).toBe(3);
    await sweep({ line: line.name, send: note });
    expect(ids).toHaveLength(3);
    expect(await statusOf(callId)).toBe("failed");
    expect(must(await db().rpc("request_analysis", { p_call_id: callId }))).toBe(true);
    await sweep({ line: line.name, send: workerNow(deps) });
    expect(await statusOf(callId)).toBe("analysed");
  });
});

describe("nothing is done twice", () => {
  it("the same delivery, the same content under another id, and one event five times at once: one model call, one set of doubts", async () => {
    const line = makeLine();
    const model = analyst();
    const deps: LearningDeps = { line: line.name, models: { analyse: model } };
    const callId = await startCall(line);
    const events: DueEvent[] = [];
    const keep: SendEvents = async (sent) => events.push(...sent);
    const eventId = `test-${randomUUID()}`;
    expect(await deliver(callId, keep, eventId)).toBe("stored");
    expect(await deliver(callId, keep, eventId)).toBe("duplicate");
    expect(await deliver(callId, keep)).toBe("duplicate");
    expect(events).toHaveLength(1);
    await Promise.all(Array.from({ length: 5 }, () => workerNow(deps)(events)));
    await workerNow(deps)(events);
    expect(model.asked).toBe(1);
    expect(await doubtsOf(callId)).toHaveLength(1);
  });

  it("a failed analysis is sent again under a new id, three times in all, and then only after Retry", async () => {
    const line = makeLine();
    const callId = await storedCall(line);
    const ids: string[] = [];
    const worker =
      (model: ModelClient): SendEvents =>
      async (events) => {
        ids.push(...events.map((e) => e.id));
        await workerNow({ line: line.name, models: { analyse: model } })(events);
      };
    for (let i = 0; i < 4; i++) await sweep({ line: line.name, send: worker(failing) });
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(await statusOf(callId)).toBe("failed");

    expect(must(await db().rpc("request_analysis", { p_call_id: callId }))).toBe(true);
    expect(must(await db().rpc("request_analysis", { p_call_id: callId }))).toBe(false);
    await sweep({ line: line.name, send: worker(analyst()) });
    expect(new Set(ids).size).toBe(4);
    expect(await statusOf(callId)).toBe("analysed");
  });
});

describe("simulated calls for a list of twenty", () => {
  it("one call for every firm that may be called, only the other one skipped, several conversations at a time and never more than five", async () => {
    const line = makeLine();
    const firms: string[] = [];
    for (let i = 0; i < 20; i++) firms.push((await makeFirm()).id);
    must(await db().from("firm").update({ call_label: "do_not_call" }).eq("id", firms[7]));
    const rules = must(
      await db().from("list_rules_version").select("version").order("version").limit(1).single(),
    ) as { version: number };
    const [group] = ownerInsert<{ id: string }>("firm_group", {
      city_key: `zz-test-place-${randomUUID().slice(0, 8)}`,
      seq: 1,
      rules_version: rules.version,
      created_by: "TEST",
    });
    groupIds.push(group.id);
    ownerInsert(
      "group_member",
      firms.map((firm_id, i) => ({
        group_id: group.id,
        firm_id,
        position: i + 1,
        slot: "solo",
        reason: "TEST",
      })),
    );

    let writing = 0;
    let most = 0;
    // Answers nothing usable, so the conversation is built from the template; only the time it takes matters.
    const slow: ModelClient = async () => {
      most = Math.max(most, ++writing);
      await new Promise((resolve) => setTimeout(resolve, 50));
      writing--;
      return { ok: false, reason: "TEST no answer" };
    };
    const deps: LearningDeps = {
      line: line.name,
      models: { simulate: slow, analyse: analyst() },
    };
    const skipped = new Map<string, string>();
    let done = false;
    for (let request = 0; request < 6 && !done; request++) {
      const step = await simulateGroup(group.id, LEAD, {}, deps);
      if (!step.ok) throw new Error(step.message);
      expect(step.problems).toEqual([]);
      for (const { firmId, reason } of step.skipped) skipped.set(firmId, reason);
      done = step.done;
    }
    expect(done).toBe(true);
    expect([...skipped]).toEqual([[firms[7], "do_not_call"]]);
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(5);

    const calls = must(
      await db().from("sales_call").select("firm_id, result").in("firm_id", firms),
    ) as { firm_id: string; result: string | null }[];
    expect(calls.map((c) => c.firm_id).sort()).toEqual(
      firms.filter((id) => id !== firms[7]).sort(),
    );
    expect(calls.every((c) => c.result !== null)).toBe(true);
    expect(await simulationProgress(group.id, { line: line.name })).toMatchObject({
      withTranscript: 19,
      withResult: 19,
      analysing: 19,
    });
  }, 60_000);
});
