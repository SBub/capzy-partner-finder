import { db, must } from "../db";
import { inParallel } from "../in-parallel";
import type { LearningDeps } from "./llm";
import { latestScriptVersion, openProposalsCount, type LearningActor } from "./proposals";
import { LEARNING_SETTINGS } from "./settings";
import { planForCall, simulateConversation } from "./simulate";
import { displayActor } from "../auth/actor-name";

type Member = { firm_id: string; position: number };
type CallRow = {
  id: string;
  firm_id: string;
  actor: string;
  script_version: number;
  is_simulated: boolean;
  auto_run: boolean;
  recording: string;
  started_at: string;
  ended_at: string | null;
  result: string | null;
};
type TranscriptRow = {
  call_id: string;
  status: "received" | "analysed" | "failed";
  attempts: number;
};

export type SimulationProgress = {
  /** Firms in the list. */
  total: number;
  /** Firms that have a simulated call. */
  simulated: number;
  /** Of those: transcript stored, result saved, analysis done or failed. */
  withTranscript: number;
  withResult: number;
  analysed: number;
  analysisFailed: number;
  /** Transcripts the background worker still has to analyse, those that failed and will be tried again included. */
  analysing: number;
  /** True while a check for new suggestions is owed for the script in use. Until it is done, "no suggestion" is not an answer. */
  suggestionCheckWaiting: boolean;
  /** Firms with no call yet. Some of them may not be callable; those are listed as skipped by a run. */
  notStarted: number;
  /** Firms that have a call that is not simulated: never touched here. */
  realCalls: number;
  /** Script versions used by the simulated calls of this list. */
  scriptVersions: number[];
  openProposals: number;
  /**
   * Who is running the simulation of this list right now, read from the run's lease in the database
   * (table simulation_run): null when nobody is, or when the last run stopped renewing its lease.
   * `by` is the saved actor text; show it with displayActor().
   */
  runInProgress: { by: string; until: string } | null;
};

export type SimulateGroupResult =
  | {
      ok: true;
      /** True when nothing is left to do for this list. The screen stops asking. */
      done: boolean;
      /** Firms still waiting: not started, or started and not finished. */
      remaining: number;
      /** What this request worked on. */
      processed: {
        firmId: string;
        callId: string;
        persona: string;
        result: string | null;
        written: string | null;
      }[];
      /** Firms the call rules refused, with the rule's name: firm_taken, called_today, do_not_contact, do_not_call, practice_already_contacted, already_called. */
      skipped: { firmId: string; reason: string }[];
      problems: { firmId: string; message: string }[];
      progress: SimulationProgress;
    }
  | {
      ok: false;
      error: "sales_lead_only" | "group_not_found" | "run_in_progress";
      message: string;
      /** For run_in_progress: who holds the run, as saved. */
      runBy?: string | null;
    };

const SKIP_REASONS = [
  "firm_taken",
  "called_today",
  "do_not_contact",
  "do_not_call",
  "practice_already_contacted",
  "already_called",
  "firm_not_found",
];

async function members(groupId: string): Promise<Member[] | null> {
  const [group, rows] = await Promise.all([
    db().from("firm_group").select("id").eq("id", groupId).maybeSingle(),
    db().from("group_member").select("firm_id, position").eq("group_id", groupId).order("position"),
  ]);
  return must(group) ? (must(rows) as Member[]) : null;
}

async function callsOf(firmIds: string[]): Promise<CallRow[]> {
  if (firmIds.length === 0) return [];
  return must(
    await db()
      .from("sales_call")
      .select(
        "id, firm_id, actor, script_version, is_simulated, auto_run, recording, started_at, ended_at, result",
      )
      .in("firm_id", firmIds)
      .order("started_at"),
  ) as CallRow[];
}

async function transcriptsOf(callIds: string[]): Promise<Map<string, TranscriptRow>> {
  if (callIds.length === 0) return new Map();
  const rows = must(
    await db().from("call_transcript").select("call_id, status, attempts").in("call_id", callIds),
  ) as TranscriptRow[];
  return new Map(rows.map((r) => [r.call_id, r]));
}

/**
 * Where the simulation of one list stands. Counted from the database, so it is right after a crash too.
 * `firmIds` are the members of the list when the caller has read them already.
 */
export async function simulationProgress(
  groupId: string,
  deps: Pick<LearningDeps, "line"> & { firmIds?: string[] } = {},
): Promise<SimulationProgress | null> {
  const list = deps.firmIds ?? (await members(groupId))?.map((m) => m.firm_id);
  if (!list) return null;
  const [{ calls, simulated, transcripts }, checkWaiting, proposals, running] = await Promise.all([
    simulatedCallsOf(list),
    suggestionCheckWaiting(deps.line),
    openProposalsCount(deps),
    runInProgress(groupId),
  ]);
  const firmsWithCall = new Set(calls.map((c) => c.firm_id));
  const count = (status: TranscriptRow["status"]) =>
    simulated.filter((c) => transcripts.get(c.id)?.status === status).length;
  return {
    total: list.length,
    simulated: new Set(simulated.map((c) => c.firm_id)).size,
    withTranscript: simulated.filter((c) => transcripts.has(c.id)).length,
    withResult: simulated.filter((c) => c.ended_at !== null).length,
    analysed: count("analysed"),
    analysisFailed: count("failed"),
    analysing: simulated.filter((c) => analysisWaiting(transcripts.get(c.id))).length,
    suggestionCheckWaiting: checkWaiting,
    notStarted: list.filter((id) => !firmsWithCall.has(id)).length,
    realCalls: new Set(calls.filter((c) => !c.is_simulated).map((c) => c.firm_id)).size,
    scriptVersions: [...new Set(simulated.map((c) => c.script_version))].sort((a, b) => a - b),
    openProposals: proposals,
    runInProgress: running,
  };
}

/** The calls of these firms, and the transcripts of the simulated ones. */
async function simulatedCallsOf(firmIds: string[]) {
  const calls = await callsOf(firmIds);
  const simulated = calls.filter((c) => c.is_simulated);
  return { calls, simulated, transcripts: await transcriptsOf(simulated.map((c) => c.id)) };
}

const analysisWaiting = (transcript: Pick<TranscriptRow, "status" | "attempts"> | undefined) =>
  transcript?.status === "received" ||
  (transcript?.status === "failed" && transcript.attempts < LEARNING_SETTINGS.analysisMaxAttempts);

async function suggestionCheckWaiting(line?: string): Promise<boolean> {
  const rows = must(
    await db()
      .from("suggestion_check")
      .select("id")
      .eq("script_version", await latestScriptVersion(line))
      .is("done_at", null)
      .limit(1),
  ) as { id: string }[];
  return rows.length > 0;
}

/** The fresh lease on this list's run, if there is one. */
async function runInProgress(groupId: string): Promise<SimulationProgress["runInProgress"]> {
  const row = must(
    await db()
      .from("simulation_run")
      .select("run_by, expires_at")
      .eq("group_id", groupId)
      .maybeSingle(),
  ) as { run_by: string; expires_at: string } | null;
  if (!row || new Date(row.expires_at).getTime() <= Date.now()) return null;
  return { by: row.run_by, until: row.expires_at };
}

/**
 * A call started by "Simulate the list" that has no transcript or no result yet. Its analysis is not a
 * stage of the run: the background worker does it. Pure.
 */
export function unfinished(
  call: Pick<CallRow, "auto_run" | "is_simulated" | "result" | "ended_at">,
  hasTranscript: boolean,
): boolean {
  if (!call.auto_run || !call.is_simulated || call.result === "not_recorded") return false;
  return !hasTranscript || call.ended_at === null;
}

/**
 * "SIMULATE THE LIST". For each firm of the list that has no call yet: start a simulated call through the
 * normal call rules, write and deliver its conversation through the webhook, save the result the made-up
 * accountant's answers imply. Nobody is phoned. The transcripts are analysed by the background worker,
 * like any other; simulationProgress says how many still wait.
 *
 * One request does a batch of firms (LEARNING_SETTINGS.simulateBatch, or `limit`) and says what is left;
 * the screen asks again until `done`. The calls are started one after another, a quick database step that
 * applies the call rules; the conversations are then written a few at a time (simulateAtOnce).
 *
 * Safe to press twice, and safe if a request dies half-way: every stage reads from the database what is
 * already there. A started call is never started again (the database refuses a second call for the
 * practice), a delivered transcript is a duplicate the second time, and a saved result cannot be saved
 * twice.
 *
 * One run per list at a time: each request takes or renews a lease on the list in the database
 * (claim_simulation_run). While one lead's lease is fresh, another lead's request is answered
 * "run_in_progress" with the holder's name and does nothing. The lease is given back when the list is
 * done; a run that died stops renewing it, and after LEARNING_SETTINGS.simulationLeaseSeconds anyone
 * may carry on.
 *
 * Only a sales lead may run it.
 */
export async function simulateGroup(
  groupId: string,
  actor: LearningActor,
  opts: { limit?: number } = {},
  deps: LearningDeps = {},
): Promise<SimulateGroupResult> {
  if (actor.role !== "sales_lead")
    return {
      ok: false,
      error: "sales_lead_only",
      message: "Only a sales lead can simulate the list. Nothing was changed.",
    };
  const list = await members(groupId);
  if (!list) return { ok: false, error: "group_not_found", message: "This list was not found." };

  const lease = must(
    await db().rpc("claim_simulation_run", {
      p_group_id: groupId,
      p_actor: actor.name,
      p_lease_seconds: LEARNING_SETTINGS.simulationLeaseSeconds,
    }),
  ) as { held: boolean; run_by?: string | null };
  if (!lease.held) {
    const who = lease.run_by ? displayActor(lease.run_by) : "Someone else";
    return {
      ok: false,
      error: "run_in_progress",
      message: `${who} is running the simulated calls of this list right now. Nothing was changed; try again in a minute or two.`,
      runBy: lease.run_by ?? null,
    };
  }

  const limit = Math.max(1, Math.min(opts.limit ?? LEARNING_SETTINGS.simulateBatch, 10));
  const startedAt = Date.now();
  const outOfTime = () => Date.now() - startedAt > LEARNING_SETTINGS.simulateBudgetMs;
  const firmIds = list.map((m) => m.firm_id);
  const calls = await callsOf(firmIds);
  const transcripts = await transcriptsOf(calls.map((c) => c.id));

  const processed: Extract<SimulateGroupResult, { ok: true }>["processed"] = [];
  const skipped: { firmId: string; reason: string }[] = [];
  const problems: { firmId: string; message: string }[] = [];

  // The calls this request works on: first those an earlier request left half-way.
  const batch = calls.filter((c) => unfinished(c, transcripts.has(c.id))).slice(0, limit);

  // Then firms that have no call at all, in list order.
  const firmsWithCall = new Set(calls.map((c) => c.firm_id));
  const version = await latestScriptVersion(deps.line);
  for (const member of list) {
    if (batch.length + problems.length >= limit || outOfTime()) break;
    if (firmsWithCall.has(member.firm_id)) continue;
    const started = await db().rpc("start_simulated_call", {
      p_firm_id: member.firm_id,
      p_actor: actor.name,
      p_script_version: version,
    });
    if (started.error) {
      const reason = SKIP_REASONS.find((r) => started.error!.message.includes(r));
      if (reason) skipped.push({ firmId: member.firm_id, reason });
      else problems.push({ firmId: member.firm_id, message: started.error.message });
      continue;
    }
    firmsWithCall.add(member.firm_id);
    batch.push({
      id: String(started.data),
      firm_id: member.firm_id,
      actor: actor.name,
      script_version: version,
      is_simulated: true,
      auto_run: true,
      recording: "agreed",
      started_at: new Date().toISOString(),
      ended_at: null,
      result: null,
    });
  }

  await inParallel(batch, LEARNING_SETTINGS.simulateAtOnce, async (call) => {
    if (outOfTime()) return; // started and saved: the next request writes its conversation
    try {
      processed.push(await advanceCall(call, deps));
    } catch (error) {
      problems.push({
        firmId: call.firm_id,
        message: error instanceof Error ? error.message : "unknown error",
      });
    }
  });

  // What is left, read again from the database.
  const after = await callsOf(firmIds);
  const afterTranscripts = await transcriptsOf(after.map((c) => c.id));
  const withCall = new Set(after.map((c) => c.firm_id));
  const refused = new Set(skipped.map((s) => s.firmId));
  const remaining =
    after.filter((c) => unfinished(c, afterTranscripts.has(c.id))).length +
    list.filter((m) => !withCall.has(m.firm_id) && !refused.has(m.firm_id)).length;
  // Finished: the lease goes back at once. Not finished: it stays until the next request renews it.
  if (remaining === 0)
    must(await db().rpc("release_simulation_run", { p_group_id: groupId, p_actor: actor.name }));
  const progress = (await simulationProgress(groupId, deps))!;
  return { ok: true, done: remaining === 0, remaining, processed, skipped, problems, progress };
}

/** Does every stage of one simulated call that is still missing, in order. Each stage is safe to repeat. */
async function advanceCall(
  call: CallRow,
  deps: LearningDeps,
): Promise<Extract<SimulateGroupResult, { ok: true }>["processed"][number]> {
  const { plan } = await planForCall(call);

  const simulated = await simulateConversation(call.id, deps);
  if (!simulated.ok) throw new Error(simulated.message);

  const fresh = must(
    await db().from("sales_call").select("ended_at, result").eq("id", call.id).single(),
  ) as { ended_at: string | null; result: string | null };
  let result = fresh.result;
  if (fresh.ended_at === null) {
    result = plan.outcome;
    const saved = await db().rpc("record_result", {
      p_call_id: call.id,
      p_actor: call.actor,
      p_result: plan.outcome,
      p_callback_at: plan.outcome === "call_back" ? callbackDate(call.started_at) : null,
      p_main_doubt: plan.raised[0]?.type ?? null,
      p_notes: { source: "simulator", persona: plan.persona.id },
    });
    // Saved by another request a moment ago: that is the same result.
    if (saved.error && !saved.error.message.includes("result_already_saved"))
      throw new Error(saved.error.message);
  }

  return {
    firmId: call.firm_id,
    callId: call.id,
    persona: plan.persona.id,
    result,
    written: simulated.written,
  };
}

function callbackDate(startedAt: string): string {
  return new Date(
    new Date(startedAt).getTime() + LEARNING_SETTINGS.simulatedCallbackDays * 86_400_000,
  ).toISOString();
}

export type ResetResult =
  | {
      ok: true;
      callsRemoved: number;
      firmsRestored: number;
      proposalsRemoved: number;
      versionsRemoved: number[];
      /** Versions that came from simulated calls but are still used by other calls: kept, with their suggestion. */
      keptVersions: number[];
      profilesRemoved: number;
    }
  | { ok: false; error: "sales_lead_only" | "group_not_found" | "failed"; message: string };

/**
 * Puts one list back to how it was before any simulation, so the demo can be shown again:
 * removes the simulated calls of its firms with their transcripts, doubts and status history, the
 * suggestions that rest only on those calls, and script versions approved from such suggestions;
 * firm statuses go back. One database step (reset_simulation): all of it or nothing.
 * It cannot touch a call that is not simulated, and it cannot touch the "do not contact" list.
 * Only a sales lead may run it.
 */
export async function resetSimulation(groupId: string, actor: LearningActor): Promise<ResetResult> {
  if (actor.role !== "sales_lead")
    return {
      ok: false,
      error: "sales_lead_only",
      message: "Only a sales lead can reset the simulation. Nothing was changed.",
    };
  const { data, error } = await db().rpc("reset_simulation", { p_group_id: groupId });
  if (error) {
    if (error.message.includes("group_not_found"))
      return { ok: false, error: "group_not_found", message: "This list was not found." };
    return {
      ok: false,
      error: "failed",
      message: `The simulation was NOT reset: ${error.message}`,
    };
  }
  const r = data as {
    calls_removed: number;
    firms_restored: number;
    proposals_removed: number;
    versions_removed: number[];
    kept_versions: number[];
    profiles_removed: number;
  };
  return {
    ok: true,
    callsRemoved: r.calls_removed,
    firmsRestored: r.firms_restored,
    proposalsRemoved: r.proposals_removed,
    versionsRemoved: r.versions_removed,
    keptVersions: r.kept_versions,
    profilesRemoved: r.profiles_removed,
  };
}
