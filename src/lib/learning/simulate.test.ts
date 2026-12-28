import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "../../../tests/setup/fake-db";
import type { ModelClient } from "../extract/model";
import { SCRIPT_V1 } from "../playbook/script-v1";
import { pickPersona, planFor } from "./personas";
import { SIMULATED_ACCOUNTANT, SIMULATED_NOTICE, TEMPLATE_NOTICE } from "./settings";
import { deliverSigned, planForCall, simulateConversation, simulatedEventId } from "./simulate";

let database: FakeDb;
vi.mock("../db", async (original) => ({
  ...(await original<typeof import("../db")>()),
  db: () => database.client,
}));

const CALL_ID = "0b0f4a52-1111-4222-8333-444455556666";
const FIRM_ID = "0b0f4a52-aaaa-4bbb-8ccc-ddddeeeeffff";
const STARTED = "2026-03-04T10:00:00.000Z";
type Stored = {
  p_event_id: string;
  p_call_id: string;
  p_source: string;
  p_occurred_at: string;
  p_lines: { speaker: string; text: string; step?: string }[];
  p_meta: Record<string, unknown>;
};

let stored: Stored[];
const seed = (
  callOver: Record<string, unknown> = {},
  transcripts: Record<string, unknown>[] = [],
) => {
  stored = [];
  database = fakeDb(
    {
      sales_call: [
        {
          id: CALL_ID,
          firm_id: FIRM_ID,
          actor: "TEST Person A",
          script_version: 1,
          recording: "agreed",
          is_simulated: true,
          started_at: STARTED,
          ended_at: null,
          result: null,
          ...callOver,
        },
      ],
      script_version: [{ version: 1, line: "main", content: SCRIPT_V1 }],
      call_transcript: transcripts,
      firm: [
        {
          id: FIRM_ID,
          name: "TEST Made-up Accountants",
          company_number: "TEST0001",
          legal_form: "ltd",
          size_label: "solo",
        },
      ],
      fact: [
        {
          id: "f1",
          firm_id: FIRM_ID,
          key: "ch.officers",
          status: "found",
          value: [{ name: "PLACEHOLDER, Ada", role: "director" }],
          source_url: "https://example.test/officers",
          superseded_at: null,
          removed_at: null,
        },
      ],
    },
    { receive_transcript: (args) => (stored.push(args as Stored), { status: "stored" }) },
  );
};

beforeEach(() => vi.stubEnv("WEBHOOK_SECRET", "test-only-secret"));
afterEach(() => vi.unstubAllEnvs());

describe("the event id of a simulated transcript", () => {
  it("is fixed by the call, so a second delivery is the same event", () => {
    expect(simulatedEventId(CALL_ID)).toBe(simulatedEventId(CALL_ID));
    expect(simulatedEventId(CALL_ID)).not.toBe(simulatedEventId(FIRM_ID));
    expect(simulatedEventId(CALL_ID)).toMatch(/^[A-Za-z0-9_.:-]{1,120}$/);
  });
});

describe("no conversation is written", () => {
  it.each([
    ["for a call that does not exist", { id: "another-call" }, "call_not_found"],
    ["for a call that is not simulated", { is_simulated: false }, "not_simulated"],
    ["when recording was not agreed", { recording: "refused" }, "recording_not_agreed"],
    ["when recording was not asked yet", { recording: "not_asked" }, "recording_not_agreed"],
    ["for a call closed without a result", { result: "not_recorded" }, "call_not_recorded"],
  ])("%s", async (_what, callOver, reason) => {
    seed(callOver);
    expect(await simulateConversation(CALL_ID, { models: {} })).toMatchObject({
      ok: false,
      reason,
    });
    expect(stored).toEqual([]);
  });

  it("when the secret that signs the delivery is not set", async () => {
    seed();
    vi.stubEnv("WEBHOOK_SECRET", "");
    expect(await simulateConversation(CALL_ID, { models: {} })).toMatchObject({
      ok: false,
      reason: "webhook_not_configured",
    });
    expect(stored).toEqual([]);
  });

  it("a second time: a call that has its transcript keeps it", async () => {
    seed({}, [{ call_id: CALL_ID, meta: { written: "mixed" } }]);
    const persona = pickPersona(FIRM_ID, 1);
    expect(await simulateConversation(CALL_ID, { models: {} })).toEqual({
      ok: true,
      transcript: "existing",
      persona: { id: persona.id, label: persona.label },
      impliedResult: planFor(FIRM_ID, 1, new Map()).outcome,
      written: "mixed",
    });
    expect(stored).toEqual([]);
  });
});

describe("the simulated conversation of one call", () => {
  it("is written from the script and delivered through the webhook as one signed event", async () => {
    seed();
    const plan = planFor(FIRM_ID, 1, new Map());
    const result = await simulateConversation(CALL_ID, { models: {} });
    expect(result).toEqual({
      ok: true,
      transcript: "stored",
      persona: { id: plan.persona.id, label: plan.persona.label },
      impliedResult: plan.outcome,
      written: "template",
    });

    expect(stored).toHaveLength(1);
    const event = stored[0];
    expect(event).toMatchObject({
      p_event_id: simulatedEventId(CALL_ID),
      p_call_id: CALL_ID,
      p_source: "simulator",
      p_occurred_at: STARTED,
    });
    expect(event.p_meta).toEqual({
      simulated: true,
      persona: plan.persona.id,
      written: "template",
      implied_result: plan.outcome,
      outcome_improved_by_rule: false,
    });
    expect(event.p_lines.slice(0, 2)).toEqual([
      { speaker: "Note", text: SIMULATED_NOTICE },
      { speaker: "Note", text: TEMPLATE_NOTICE },
    ]);
    // The salesperson is named by role, the greeting names nobody, and the firm's director is never written in.
    const opening = event.p_lines.find((l) => l.step === "who_and_why")!;
    expect(opening.speaker).toBe("Salesperson");
    expect(opening.text).toContain("Hi there, it's TEST Person A from Capzy.");
    const everything = JSON.stringify(event.p_lines);
    expect(everything).not.toContain("Ada");
    expect(everything).not.toContain("PLACEHOLDER");
    expect(everything).not.toContain("TEST Made-up Accountants");
    expect(
      event.p_lines.filter((l) => l.speaker === SIMULATED_ACCOUNTANT).length,
    ).toBeGreaterThanOrEqual(5);
  });

  it("gives the model the manner of speaking and the open script lines, and nothing about the firm", async () => {
    seed();
    let seen = "";
    const model: ModelClient = async (input) => {
      seen = `${input.system}\n${input.user}`;
      return { ok: true, text: '{"lines":[{"id":"a1","text":"Speaking, go on."}]}' };
    };
    const result = await simulateConversation(CALL_ID, { models: { simulate: model } });
    expect(result).toMatchObject({ ok: true, written: "mixed" });
    expect(seen).toContain("Hi [name], it's [me] from Capzy.");
    for (const secret of [
      "TEST Made-up Accountants",
      "Ada",
      "PLACEHOLDER",
      "TEST0001",
      "TEST Person A",
      FIRM_ID,
    ])
      expect(seen).not.toContain(secret);
    expect(
      stored[0].p_lines.some(
        (l) => l.speaker === SIMULATED_ACCOUNTANT && l.text === "Speaking, go on.",
      ),
    ).toBe(true);
  });

  it("still works with the fixed lines when the model fails or answers nonsense", async () => {
    seed();
    expect(
      await simulateConversation(CALL_ID, {
        models: {
          simulate: async () => {
            throw new Error("TEST model is away");
          },
        },
      }),
    ).toMatchObject({ ok: true, written: "template" });
    seed();
    expect(
      await simulateConversation(CALL_ID, {
        models: { simulate: async () => ({ ok: true, text: "not json" }) },
      }),
    ).toMatchObject({ ok: true, written: "template" });
    seed();
    expect(
      await simulateConversation(CALL_ID, {
        models: { simulate: async () => ({ ok: false, reason: "TEST timeout" }) },
      }),
    ).toMatchObject({ ok: true, written: "template" });
  });

  it("reports the reason when the webhook refuses the transcript", async () => {
    seed();
    database = fakeDb(database.tables, {
      receive_transcript: () => ({ status: "rejected", reason: "call_not_found" }),
    });
    expect(await simulateConversation(CALL_ID, { models: {} })).toEqual({
      ok: false,
      reason: "webhook_rejected",
      message: "The transcript was not accepted (call_not_found).",
    });
  });

  it("reports an existing transcript when the same event was delivered a moment earlier", async () => {
    seed();
    database = fakeDb(database.tables, {
      receive_transcript: () => ({ status: "duplicate", first_outcome: "stored" }),
    });
    expect(await simulateConversation(CALL_ID, { models: {} })).toMatchObject({
      ok: true,
      transcript: "existing",
    });
  });
});

describe("the plan of a call", () => {
  it("follows the script version the call started with: a doubt that version answers can be accepted", async () => {
    const answering = {
      ...SCRIPT_V1,
      steps: SCRIPT_V1.steps.map((s) =>
        s.id === "offer"
          ? {
              ...s,
              answersDoubts: [
                "commission_allowed",
                "extra_work",
                "other_broker",
                "client_trust",
                "new_company",
              ],
            }
          : s,
      ),
    };
    database = fakeDb({
      script_version: [
        { version: 1, content: SCRIPT_V1 },
        { version: 2, content: answering },
      ],
    });
    const firms = Array.from(
      { length: 30 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    const old = await Promise.all(
      firms.map((firm_id) => planForCall({ firm_id, script_version: 1 })),
    );
    const fresh = await Promise.all(
      firms.map((firm_id) => planForCall({ firm_id, script_version: 2 })),
    );
    expect(old.every((p) => p.plan.accepted.length === 0 && p.script === SCRIPT_V1)).toBe(true);
    expect(
      fresh.some(
        (p) => p.plan.accepted.length > 0 && p.plan.accepted[0].answeredInStep === "offer",
      ),
    ).toBe(true);
  });
});

describe("a signed delivery from the simulator", () => {
  it("carries a signature the webhook accepts for exactly this body", async () => {
    seed();
    const body = {
      event_id: "evt-test-1",
      call_id: CALL_ID,
      source: "simulator",
      transcript: [{ speaker: "Accountant", text: "TEST line." }],
    };
    expect(await deliverSigned(body)).toMatchObject({
      httpStatus: 200,
      body: { ok: true, status: "stored" },
    });
    expect(stored[0].p_event_id).toBe("evt-test-1");
    // Without the secret the same delivery cannot even be signed.
    vi.stubEnv("WEBHOOK_SECRET", "");
    await expect(deliverSigned(body)).rejects.toThrow("WEBHOOK_SECRET must be set");
  });
});
