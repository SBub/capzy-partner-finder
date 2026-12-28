import type { ScriptContent } from "../contracts";
import { db, must } from "../db";
import { allRows } from "../pick/data";
import { speakerRole, type TranscriptLine } from "./conversation";
import { DOUBT_TYPES, OTHER_DOUBT, doubtLabel } from "./doubts";
import { PERSONAS, type Outcome } from "./personas";
import { SIMULATED_NOTICE, SIMULATOR_RULE_TEXT, TEMPLATE_NOTICE } from "./settings";

export type CallLearning = {
  callId: string;
  isSimulated: boolean;
  /** Why there is no transcript and never will be, or null. */
  noTranscriptReason: "recording_refused" | "call_not_recorded" | null;
  /** True when the screen may ask for the simulated conversation (simulateCallAction). */
  canSimulate: boolean;
  transcript: null | {
    /** received: waiting for the analysis. analysed: done. failed: it did not work and can be run again. */
    status: "received" | "analysed" | "failed";
    statusReason: string | null;
    source: string;
    /** Always shown with a simulated transcript. */
    notice: string | null;
    /** "template" when the model was not available: the screen says "written from a template". */
    written: "model" | "template" | "mixed" | null;
    templateNotice: string | null;
    persona: { id: string; label: string } | null;
    impliedResult: Outcome | null;
    /** True when the simulator's rule made this call end one step better. */
    outcomeImprovedByRule: boolean;
    /** Null once the text was deleted (90 days after the call). */
    lines:
      | {
          number: number;
          speaker: string;
          role: "note" | "salesperson" | "accountant";
          text: string;
          step: string | null;
        }[]
      | null;
    receivedAt: string;
    deleteAfter: string;
    textDeletedAt: string | null;
    analysedAt: string | null;
    /** Quotes the model gave that were not in the transcript, and were dropped. */
    doubtsRejected: number | null;
  };
  doubts: {
    id: string;
    type: string;
    label: string;
    quote: string | null;
    lineNumber: number;
    afterStep: string | null;
    afterStepTitle: string | null;
    answered: boolean;
  }[];
};

/** Everything the call page shows about the conversation and what was learned from it. */
export async function getCallLearning(callId: string): Promise<CallLearning | null> {
  const call = must(
    await db()
      .from("sales_call")
      .select("id, actor, script_version, recording, is_simulated, result")
      .eq("id", callId)
      .maybeSingle(),
  ) as {
    id: string;
    actor: string;
    script_version: number;
    recording: string;
    is_simulated: boolean;
    result: string | null;
  } | null;
  if (!call) return null;
  const t = must(
    await db().from("call_transcript").select("*").eq("call_id", callId).maybeSingle(),
  ) as {
    status: "received" | "analysed" | "failed";
    status_reason: string | null;
    source: string;
    is_simulated: boolean;
    meta: {
      persona?: string;
      written?: string;
      implied_result?: string;
      outcome_improved_by_rule?: boolean;
    } | null;
    lines: TranscriptLine[] | null;
    received_at: string;
    delete_after: string;
    text_deleted_at: string | null;
    analysed_at: string | null;
    doubts_rejected: number | null;
  } | null;
  const noTranscriptReason =
    call.recording !== "agreed"
      ? "recording_refused"
      : call.result === "not_recorded"
        ? "call_not_recorded"
        : null;
  const base = {
    callId,
    isSimulated: call.is_simulated,
    noTranscriptReason,
    canSimulate: call.is_simulated && !noTranscriptReason && !t,
  } as const;
  if (!t) return { ...base, transcript: null, doubts: [] };

  const script = (
    must(
      await db()
        .from("script_version")
        .select("content")
        .eq("version", call.script_version)
        .maybeSingle(),
    ) as { content: ScriptContent } | null
  )?.content;
  const titles = new Map<string, string>([
    ...(script?.steps ?? []).map((s) => [s.id, s.title] as [string, string]),
    ["find_out", "Find out"],
  ]);
  const doubts = must(
    await db()
      .from("call_doubt")
      .select("id, doubt_type, quote, line_index, after_step, answered")
      .eq("call_id", callId)
      .order("line_index"),
  ) as {
    id: string;
    doubt_type: string;
    quote: string | null;
    line_index: number;
    after_step: string | null;
    answered: boolean;
  }[];
  const persona = PERSONAS.find((p) => p.id === t.meta?.persona);
  const written =
    t.meta?.written === "model" || t.meta?.written === "template" || t.meta?.written === "mixed"
      ? t.meta.written
      : null;
  const implied =
    (["joined", "call_back", "not_interested", "do_not_contact"] as const).find(
      (o) => o === t.meta?.implied_result,
    ) ?? null;

  return {
    ...base,
    transcript: {
      status: t.status,
      statusReason: t.status_reason,
      source: t.source,
      notice: t.is_simulated ? SIMULATED_NOTICE : null,
      written: t.is_simulated ? written : null,
      templateNotice: t.is_simulated && written === "template" ? TEMPLATE_NOTICE : null,
      persona: t.is_simulated && persona ? { id: persona.id, label: persona.label } : null,
      impliedResult: t.is_simulated ? implied : null,
      outcomeImprovedByRule: t.meta?.outcome_improved_by_rule === true,
      lines:
        t.lines?.map((l, i) => ({
          number: i + 1,
          speaker: l.speaker,
          role: speakerRole(l.speaker, call.actor),
          text: l.text,
          step: l.step ?? null,
        })) ?? null,
      receivedAt: t.received_at,
      deleteAfter: t.delete_after,
      textDeletedAt: t.text_deleted_at,
      analysedAt: t.analysed_at,
      doubtsRejected: t.doubts_rejected,
    },
    doubts: doubts.map((d) => ({
      id: d.id,
      type: d.doubt_type,
      label: doubtLabel(d.doubt_type, script),
      quote: d.quote,
      lineNumber: d.line_index,
      afterStep: d.after_step,
      afterStepTitle: d.after_step ? (titles.get(d.after_step) ?? null) : null,
      answered: d.answered,
    })),
  };
}

export type VersionComparison = {
  /** True when every call counted here was simulated. The screen must show `note` then. */
  simulatedOnly: boolean;
  /** The simulator's rule in plain words, to print under the table whenever simulated calls are in it. */
  note: string;
  versions: {
    version: number;
    approvedBy: string;
    approvedAt: string;
    changeSummary: string | null;
    basedOnSimulatedCalls: boolean;
    /** The one step that changed against the version before, when this version came from a suggestion. */
    change: {
      doubtType: string;
      stepId: string;
      addedLines: string[];
      stepBefore: string[];
      stepAfter: string[];
    } | null;
    calls: { simulated: number; real: number };
    /** Calls whose transcript was analysed. Doubt counts are out of this number. */
    analysed: { simulated: number; real: number };
    /** How the calls ended, e.g. { joined: 2, call_back: 5 }. "open" = no result saved yet. */
    outcomes: Record<string, { simulated: number; real: number }>;
    /** One row per doubt type that was raised at least once. */
    doubts: {
      type: string;
      label: string;
      callsRaised: number;
      callsNotAnswered: number;
      simulatedCallsRaised: number;
    }[];
  }[];
};

/**
 * "Version 1 against version 2": calls, how they ended, and which doubts were raised, per script version.
 * Counted from the database tables, never from analytics events. Small numbers: show the counts, not percentages.
 */
export async function versionComparison(deps: { line?: string } = {}): Promise<VersionComparison> {
  const versions = must(
    await db()
      .from("script_version")
      .select(
        "version, content, approved_by, approved_at, change_summary, change, based_on_simulated_calls",
      )
      .eq("line", deps.line ?? "main")
      .order("version"),
  ) as {
    version: number;
    content: ScriptContent;
    approved_by: string;
    approved_at: string;
    change_summary: string | null;
    change: {
      doubt_type: string;
      step_id: string;
      added_lines: string[];
      step_before: string[];
      step_after: string[];
    } | null;
    based_on_simulated_calls: boolean;
  }[];
  const numbers = versions.map((v) => v.version);
  if (numbers.length === 0) return { simulatedOnly: true, note: SIMULATOR_RULE_TEXT, versions: [] };
  const calls = await allRows<{
    id: string;
    script_version: number;
    is_simulated: boolean;
    result: string | null;
  }>((from, to) =>
    db()
      .from("sales_call")
      .select("id, script_version, is_simulated, result")
      .in("script_version", numbers)
      .order("id")
      .range(from, to),
  );
  const analysed = await allRows<{ call_id: string }>((from, to) =>
    db()
      .from("call_transcript")
      .select("call_id")
      .eq("status", "analysed")
      .order("call_id")
      .range(from, to),
  );
  const analysedIds = new Set(analysed.map((a) => a.call_id));
  const doubts = await allRows<{
    id: string;
    call_id: string;
    script_version: number;
    doubt_type: string;
    answered: boolean;
    is_simulated: boolean;
  }>((from, to) =>
    db()
      .from("call_doubt")
      .select("id, call_id, script_version, doubt_type, answered, is_simulated")
      .in("script_version", numbers)
      .order("id")
      .range(from, to),
  );
  const split = <T extends { is_simulated: boolean }>(rows: T[]) => ({
    simulated: rows.filter((r) => r.is_simulated).length,
    real: rows.filter((r) => !r.is_simulated).length,
  });
  const order = [...DOUBT_TYPES, OTHER_DOUBT] as string[];

  return {
    simulatedOnly: calls.every((c) => c.is_simulated),
    note: SIMULATOR_RULE_TEXT,
    versions: versions.map((v) => {
      const mine = calls.filter((c) => c.script_version === v.version);
      const myDoubts = doubts.filter((d) => d.script_version === v.version);
      const outcomes: Record<string, { simulated: number; real: number }> = {};
      for (const key of [...new Set(mine.map((c) => c.result ?? "open"))])
        outcomes[key] = split(mine.filter((c) => (c.result ?? "open") === key));
      const types = [...new Set(myDoubts.map((d) => d.doubt_type))].sort(
        (a, b) => order.indexOf(a) - order.indexOf(b),
      );
      const distinctCalls = (rows: typeof myDoubts) => new Set(rows.map((r) => r.call_id)).size;
      return {
        version: v.version,
        approvedBy: v.approved_by,
        approvedAt: v.approved_at,
        changeSummary: v.change_summary,
        basedOnSimulatedCalls: v.based_on_simulated_calls,
        change: v.change
          ? {
              doubtType: v.change.doubt_type,
              stepId: v.change.step_id,
              addedLines: v.change.added_lines,
              stepBefore: v.change.step_before,
              stepAfter: v.change.step_after,
            }
          : null,
        calls: split(mine),
        analysed: split(mine.filter((c) => analysedIds.has(c.id))),
        outcomes,
        doubts: types.map((type) => {
          const rows = myDoubts.filter((d) => d.doubt_type === type);
          return {
            type,
            label: doubtLabel(type, v.content),
            callsRaised: distinctCalls(rows),
            callsNotAnswered: distinctCalls(rows.filter((r) => !r.answered)),
            simulatedCallsRaised: distinctCalls(rows.filter((r) => r.is_simulated)),
          };
        }),
      };
    }),
  };
}
