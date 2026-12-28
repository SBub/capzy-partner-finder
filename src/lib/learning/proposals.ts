import type { Role } from "../auth/session";
import type { ScriptContent } from "../contracts";
import { db, must } from "../db";
import { allRows } from "../pick/data";
import {
  DEFAULT_STEP_FOR_DOUBT,
  OTHER_DOUBT,
  doubtLabel,
  isDoubtType,
  playbookDoubt,
  type DoubtType,
} from "./doubts";
import {
  DRAFT_SYSTEM,
  draftUserMessage,
  modelFor,
  parseDraftReply,
  type LearningDeps,
} from "./llm";
import { LEARNING_SETTINGS, undecidedText } from "./settings";
import type { Steps } from "./steps";

export type LearningActor = { name: string; role: Role | null };

type StoredStepLike = {
  id: string;
  title: string;
  text: string;
  say?: unknown;
  instruction?: unknown;
  when?: unknown;
  answersDoubts?: unknown;
};

/** The words of a stored step that are said aloud. Older versions have only `text`: the quoted parts are the words. */
export function spokenLinesOf(step: { text: string; say?: unknown }): string[] {
  if (Array.isArray(step.say) && step.say.every((l) => typeof l === "string"))
    return step.say as string[];
  return [...step.text.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

const stepText = (say: string[], instruction?: unknown) =>
  [
    ...say.map((line) => `"${line}"`),
    ...(typeof instruction === "string" && instruction ? [instruction] : []),
  ].join(" ");

// ---- the wording guard -----------------------------------------------------------------------------

const NUMBER_WORDS = [
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "fifteen",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
  "hundred",
  "hundreds",
  "thousand",
  "thousands",
  "million",
  "millions",
  "half",
  "double",
  "twice",
  "dozens",
];
/** Words that make a claim about the product or the company. Each is allowed only when the approved text uses it. */
const CLAIM_WORDS = [
  "guarantee",
  "guarantees",
  "guaranteed",
  "fca",
  "authorised",
  "authorized",
  "regulated",
  "licensed",
  "approved",
  "accredited",
  "certified",
  "insured",
  "risk-free",
  "best",
  "cheapest",
  "lowest",
  "fastest",
  "instant",
  "instantly",
  "always",
  "never",
  "unlimited",
  "award",
  "leading",
  "trusted",
  "percent",
  "percentage",
  "pounds",
  "gbp",
  "exclusive",
  "exclusivity",
  "free",
  "fee",
  "fees",
  "lenders",
  "days",
  "hours",
];

const words = (text: string) => text.toLowerCase().match(/[a-z][a-z'-]*/g) ?? [];
const numbers = (text: string) => text.match(/\d+(?:[.,]\d+)*/g) ?? [];

/**
 * Is a drafted wording safe to show? It may say only what the approved texts say:
 * every number in it must be in them, and so must every number word, money or percent sign and claim word.
 * `approved`: the approved answer to this doubt, plus the script lines already spoken today.
 * Returns the first problem in plain words, or null when the draft passes. Pure.
 */
export function draftProblem(lines: string[], approved: string[]): string | null {
  if (lines.length === 0) return "the draft was empty";
  if (lines.length > LEARNING_SETTINGS.maxProposedLines) return "the draft had too many sentences";
  const source = approved.join(" \n ");
  const sourceWords = new Set(words(source));
  const sourceNumbers = new Set(numbers(source));
  for (const line of lines) {
    if (line.length < 8 || line.length > LEARNING_SETTINGS.maxProposedLineChars)
      return "a drafted sentence was too short or too long";
    if (/[\[\]<>{}]/.test(line) || /https?:|www\./i.test(line))
      return "the draft contained a gap or a web address";
    for (const n of numbers(line))
      if (!sourceNumbers.has(n))
        return `the draft contained a number that is not in the approved answer (${n})`;
    for (const sign of ["%", "£", "$", "€"])
      if (line.includes(sign) && !source.includes(sign))
        return `the draft contained "${sign}", which is not in the approved answer`;
    for (const w of words(line)) {
      if ((NUMBER_WORDS.includes(w) || CLAIM_WORDS.includes(w)) && !sourceWords.has(w))
        return `the draft contained "${w}", which is not in the approved answer`;
    }
  }
  return null;
}

// ---- creating suggestions --------------------------------------------------------------------------

type DoubtRow = {
  id: string;
  call_id: string;
  doubt_type: string;
  after_step: string | null;
  is_simulated: boolean;
};
type ProposalRow = {
  id: string;
  script_version: number;
  doubt_type: string;
  status: "open" | "approved" | "rejected" | "superseded";
  step_id: string;
  action: "add_line" | "add_step";
  proposed_lines: string[];
  wording_source: "model" | "approved_answer" | "needs_capzy";
  wording_note: string | null;
  reason: string;
  calls_raised: number;
  calls_analysed: number;
  simulated_calls_raised: number;
  simulated_calls_analysed: number;
  threshold: number;
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  final_lines: string[] | null;
  edited: boolean | null;
  result_version: number | null;
  /**
   * The version whose calls raised it, once it was carried to a newer one. Null: its own script_version.
   * Only a version that starts from a script change in the code carries a suggestion, never a promotion.
   */
  raised_in_version: number | null;
};

export async function latestScriptVersion(line = "main"): Promise<number> {
  const version = must(await db().rpc("latest_script_version", { p_line: line })) as number | null;
  if (version === null) throw new Error("no script version is saved");
  return version;
}

async function scriptContent(version: number): Promise<ScriptContent> {
  return (
    must(await db().from("script_version").select("content").eq("version", version).single()) as {
      content: ScriptContent;
    }
  ).content;
}

/**
 * Where the new words go: the step the doubt most often followed in the calls; else the step this doubt
 * usually follows; else a new step after the last ordinary one. Pure.
 */
export function chooseStep(
  script: ScriptContent,
  type: DoubtType,
  evidence: { after_step: string | null }[],
): { stepId: string; action: "add_line" | "add_step" } {
  const ids = script.steps.map((s) => s.id);
  const tally = new Map<string, number>();
  for (const d of evidence)
    if (d.after_step && ids.includes(d.after_step))
      tally.set(d.after_step, (tally.get(d.after_step) ?? 0) + 1);
  // The step the doubt most often followed; on a tie, the earlier step of the script.
  const best = [...tally.entries()].sort(
    (a, b) => b[1] - a[1] || ids.indexOf(a[0]) - ids.indexOf(b[0]),
  )[0]?.[0];
  if (best) return { stepId: best, action: "add_line" };
  const usual = DEFAULT_STEP_FOR_DOUBT[type];
  if (ids.includes(usual)) return { stepId: usual, action: "add_line" };
  const ordinary = ids.filter((id) => id !== "next_step" && id !== "not_interested");
  return { stepId: ordinary.at(-1) ?? ids[0], action: "add_step" };
}

async function wording(
  script: ScriptContent,
  type: DoubtType,
  stepId: string,
  deps: LearningDeps,
): Promise<Pick<ProposalRow, "proposed_lines" | "wording_source" | "wording_note">> {
  const entry = playbookDoubt(type, script);
  if (!entry || entry.needsCapzy) {
    return {
      proposed_lines: [],
      wording_source: "needs_capzy",
      wording_note:
        "Only Capzy can give this answer, so no wording is suggested. The sales lead writes it after asking Capzy.",
    };
  }
  const step = script.steps.find((s) => s.id === stepId);
  const fallback = (note: string) => ({
    proposed_lines: [entry.answer],
    wording_source: "approved_answer" as const,
    wording_note: note,
  });
  const model = modelFor("draft", deps);
  if (!model) return fallback("No model was available, so the approved answer is shown as it is.");
  const reply = await model({
    system: DRAFT_SYSTEM,
    user: draftUserMessage({
      doubt: entry.doubt,
      approvedAnswer: entry.answer,
      stepTitle: step?.title ?? stepId,
      stepLines: step ? spokenLinesOf(step) : [],
    }),
  });
  if (!reply.ok)
    return fallback(
      `The model did not answer (${reply.reason}), so the approved answer is shown as it is.`,
    );
  const lines = parseDraftReply(reply.text);
  if (!lines)
    return fallback(
      "The model's wording could not be read, so the approved answer is shown as it is.",
    );
  // Checked against the approved answer and the words the script already says. Nothing else is a source.
  const problem = draftProblem(lines, [
    entry.answer,
    ...script.steps.flatMap((s) => spokenLinesOf(s)),
  ]);
  if (problem)
    return fallback(
      `The model's wording was not used: ${problem}. The approved answer is shown as it is.`,
    );
  return { proposed_lines: lines, wording_source: "model", wording_note: null };
}

type ExistingRow = Pick<ProposalRow, "id" | "doubt_type" | "status" | "raised_in_version">;

/** What the analysed calls of one version say now: one piece of evidence per call and doubt. */
async function readEvidence(version: number) {
  const analysed = await allRows<{ call_id: string; is_simulated: boolean }>((from, to) =>
    db()
      .from("call_transcript")
      .select("call_id, is_simulated, sales_call!inner(script_version)")
      .eq("status", "analysed")
      .eq("sales_call.script_version", version)
      .order("call_id")
      .range(from, to),
  );
  const doubts = await allRows<DoubtRow>((from, to) =>
    db()
      .from("call_doubt")
      .select("id, call_id, doubt_type, after_step, is_simulated")
      .eq("script_version", version)
      .eq("answered", false)
      .neq("doubt_type", OTHER_DOUBT)
      .order("id")
      .range(from, to),
  );
  const existing = must(
    await db()
      .from("script_proposal")
      .select("id, doubt_type, status, raised_in_version")
      .eq("script_version", version),
  ) as ExistingRow[];
  const byType = new Map<DoubtType, DoubtRow[]>();
  for (const d of doubts) {
    if (!isDoubtType(d.doubt_type)) continue;
    const rows = byType.get(d.doubt_type) ?? [];
    // One piece of evidence per call, however often the doubt came up in it.
    const at = rows.findIndex((r) => r.call_id === d.call_id);
    byType.set(d.doubt_type, at < 0 ? [...rows, d] : rows.with(at, d));
  }
  const counts = (perCall: DoubtRow[]) => ({
    calls_raised: perCall.length,
    calls_analysed: analysed.length,
    simulated_calls_raised: perCall.filter((r) => r.is_simulated).length,
    simulated_calls_analysed: analysed.filter((a) => a.is_simulated).length,
  });
  return { analysed, existing, byType, counts };
}

/** Is this the version new calls use on its line? A version that is gone is not. */
async function isNewest(version: number): Promise<boolean> {
  const row = must(
    await db().from("script_version").select("line").eq("version", version).maybeSingle(),
  ) as { line: string } | null;
  return row !== null && (await latestScriptVersion(row.line)) === version;
}

export type RefreshResult = {
  scriptVersion: number;
  callsAnalysed: number;
  created: string[];
  updated: string[];
};

/**
 * Looks across the analysed calls of one script version and writes ONE suggestion per doubt that was
 * raised, and not answered, in at least N calls (LEARNING_SETTINGS.proposalMinCalls). Only for the newest
 * version of its line: for an older one there is nothing to suggest any more.
 * Safe to run any number of times: the database allows one suggestion per version and doubt, so a
 * second run only brings the counts and supporting calls of an open suggestion up to date.
 * A suggestion carried over from an older version (by a script change in the code, never by a promotion)
 * keeps the counts of the version it was raised on.
 * No doubt, no suggestion. Nothing here changes the script.
 */
export async function refreshProposals(
  version: number,
  steps: Steps,
  deps: LearningDeps = {},
): Promise<RefreshResult> {
  const minCalls = deps.minCalls ?? LEARNING_SETTINGS.proposalMinCalls;
  const result: RefreshResult = {
    scriptVersion: version,
    callsAnalysed: 0,
    created: [],
    updated: [],
  };
  const read = await steps.run("read", async () => {
    if (!(await isNewest(version))) return null;
    const { analysed, existing, byType } = await readEvidence(version);
    const missing = [...byType].filter(
      ([type, perCall]) =>
        perCall.length >= minCalls && !existing.some((p) => p.doubt_type === type),
    );
    if (missing.length === 0) return { analysed: analysed.length, missing: [] };
    const script = await scriptContent(version);
    return {
      analysed: analysed.length,
      missing: missing.map(([type, perCall]) => ({ type, ...chooseStep(script, type, perCall) })),
    };
  });
  if (!read) return result;
  result.callsAnalysed = read.analysed;

  for (const { type, stepId, action } of read.missing) {
    const text = await steps.run(`word-${type}`, async () =>
      wording(await scriptContent(version), type, stepId, deps),
    );
    const written = await steps.run(`write-${type}`, async () => {
      // Read again: calls may have been analysed, or taken away by a reset, while the model was asked.
      const { byType, counts } = await readEvidence(version);
      const perCall = byType.get(type) ?? [];
      if (perCall.length < minCalls) return { created: null, scriptChanged: false };
      const now = counts(perCall);
      const script = await scriptContent(version);
      const saved = await db()
        .from("script_proposal")
        .upsert(
          {
            script_version: version,
            doubt_type: type,
            step_id: stepId,
            action,
            ...text,
            ...now,
            threshold: minCalls,
            reason: `Accountants raised "${doubtLabel(type, script)}" in ${now.calls_raised} of ${now.calls_analysed} analysed calls, and script version ${version} did not answer it.`,
          },
          { onConflict: "script_version,doubt_type", ignoreDuplicates: true },
        )
        .select("id");
      // A new script version started since "read": the database refuses a suggestion for the old one.
      // Nothing to suggest there any more; the doubt is counted again under the new version.
      if (saved.error?.message.includes("script_changed"))
        return { created: null, scriptChanged: true };
      // Empty when another run wrote the same suggestion a moment earlier: that one stands.
      return { created: (must(saved) as { id: string }[])[0]?.id ?? null, scriptChanged: false };
    });
    if (written.scriptChanged) return result;
    if (written.created) result.created.push(written.created);
  }

  const counted = await steps.run("counts", async () => {
    const { existing, byType, counts } = await readEvidence(version);
    const done: string[] = [];
    for (const [type, perCall] of byType) {
      const proposal = existing.find((p) => p.doubt_type === type);
      if (proposal?.status !== "open") continue; // none, or decided: the record of what the sales lead saw stays as it was
      if ((proposal.raised_in_version ?? null) !== null) continue; // carried: its counts and quotes are of an older version
      must(
        await db()
          .from("script_proposal")
          .update({ ...counts(perCall), updated_at: new Date().toISOString() })
          .eq("id", proposal.id)
          .eq("status", "open"),
      );
      must(
        await db()
          .from("script_proposal_call")
          .upsert(
            perCall.map((r) => ({ proposal_id: proposal.id, doubt_id: r.id, call_id: r.call_id })),
            { onConflict: "proposal_id,doubt_id", ignoreDuplicates: true },
          ),
      );
      done.push(proposal.id);
    }
    return done;
  });
  result.updated = counted.filter((id) => !result.created.includes(id));
  return result;
}

/**
 * done: closed. open: asked for again while it ran, so it has to run once more. failed: let go, the
 * sweeper sends it again. not_claimed: closed already, gone, or another run has it.
 */
export type SuggestionCheckOutcome = "done" | "open" | "failed" | "not_claimed";

/** The check for new suggestions that an analysis asked for (table suggestion_check). Runs in the background worker. */
export async function runSuggestionCheck(
  checkId: string,
  steps: Steps,
  deps: LearningDeps = {},
): Promise<SuggestionCheckOutcome> {
  const claimed = await steps.run("claim", async () => {
    const [row] = must(
      await db().rpc("claim_suggestion_check", {
        p_id: checkId,
        p_lease_seconds: LEARNING_SETTINGS.claimSeconds,
      }),
    ) as { script_version: number; requests: number }[];
    return row ? { version: row.script_version, requests: row.requests } : null;
  });
  if (!claimed) return "not_claimed";
  try {
    await refreshProposals(claimed.version, steps, deps);
    // Closes only what this run saw at its claim: an analysis saved since then asked again.
    const closed = await steps.run(
      "finish",
      async () =>
        must(
          await db().rpc("finish_suggestion_check", {
            p_id: checkId,
            p_requests: claimed.requests,
          }),
        ) as boolean,
    );
    return closed ? "done" : "open";
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    await steps.run("release", async () => {
      must(await db().rpc("release_suggestion_check", { p_id: checkId, p_error: reason }));
      return null;
    });
    return "failed";
  }
}

// ---- reading suggestions ---------------------------------------------------------------------------

export type ProposalView = {
  id: string;
  /** approved: decided, and waiting to be promoted. promoted: part of a script version (decision.resultVersion). */
  status: "open" | "approved" | "promoted" | "rejected" | "superseded";
  scriptVersion: number;
  /** The version whose calls raised it. Older than scriptVersion when a script change in the code carried it to a newer version. */
  raisedInVersion: number;
  doubtType: string;
  /** The doubt as the playbook words it. */
  doubt: string;
  action: "add_line" | "add_step";
  /** The one step this suggestion changes: its words today, and its words if approved as proposed. */
  step: { id: string; title: string; currentLines: string[]; proposedLines: string[] };
  /** Only the new words. Empty when only Capzy can answer: the sales lead must write them. */
  addedLines: string[];
  wordingSource: "model" | "approved_answer" | "needs_capzy";
  wordingNote: string | null;
  /** The approved answer from the playbook that the wording had to stay within, with its source. */
  approvedAnswer: { text: string; sourceUrl: string | null; needsCapzy: boolean } | null;
  reason: string;
  counts: {
    callsRaised: number;
    callsAnalysed: number;
    simulatedCallsRaised: number;
    simulatedCallsAnalysed: number;
    threshold: number;
  };
  /** e.g. "Raised in 6 of 20 simulated calls". */
  countsText: string;
  /** True when every supporting call was simulated. The screen must say so. */
  simulatedOnly: boolean;
  evidence: {
    callId: string;
    firmId: string | null;
    isSimulated: boolean;
    quote: string | null;
    afterStep: string | null;
  }[];
  createdAt: string;
  decision: {
    by: string | null;
    at: string | null;
    reason: string | null;
    finalLines: string[] | null;
    edited: boolean;
    resultVersion: number | null;
  } | null;
};

export function countsText(
  p: Pick<
    ProposalRow,
    "calls_raised" | "calls_analysed" | "simulated_calls_raised" | "simulated_calls_analysed"
  >,
): string {
  const allSimulated = p.simulated_calls_analysed === p.calls_analysed;
  if (allSimulated) return `Raised in ${p.calls_raised} of ${p.calls_analysed} simulated calls`;
  if (p.simulated_calls_analysed === 0)
    return `Raised in ${p.calls_raised} of ${p.calls_analysed} calls`;
  return `Raised in ${p.calls_raised} of ${p.calls_analysed} calls (${p.simulated_calls_raised} of the ${p.calls_raised} were simulated)`;
}

export type ScriptChange = {
  doubtType: string;
  action: "add_line" | "add_step";
  stepId: string;
  lines: string[];
};

/** The step as it would read with the new words. Pure. */
export function applyChange(
  script: ScriptContent,
  change: ScriptChange,
): { content: ScriptContent; stepId: string; title: string; before: string[]; after: string[] } {
  const steps = (script.steps as StoredStepLike[]).map((s) => ({ ...s }));
  const at = steps.findIndex((s) => s.id === change.stepId);
  if (change.action === "add_line" && at >= 0) {
    const step = steps[at];
    const before = spokenLinesOf(step);
    const after = [...before, ...change.lines];
    const answers = Array.isArray(step.answersDoubts)
      ? (step.answersDoubts as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    steps[at] = {
      ...step,
      say: after,
      text: stepText(after, step.instruction),
      answersDoubts: [...new Set([...answers, change.doubtType])],
    };
    return {
      content: { ...script, steps } as ScriptContent,
      stepId: step.id,
      title: step.title,
      before,
      after,
    };
  }
  let id = `answer_${change.doubtType}`;
  while (steps.some((s) => s.id === id)) id += "_2";
  const title = `Answer: ${doubtLabel(change.doubtType, script)}`;
  const added: StoredStepLike = {
    id,
    title,
    say: change.lines,
    text: stepText(change.lines),
    answersDoubts: [change.doubtType],
  };
  steps.splice(at >= 0 ? at + 1 : steps.length, 0, added);
  return {
    content: { ...script, steps } as ScriptContent,
    stepId: id,
    title,
    before: [],
    after: change.lines,
  };
}

/**
 * Changes in the order the script is read: by the step they name (a step that is gone comes last); at
 * one step, added lines before new steps; otherwise the order given. Pure.
 */
function inScriptOrder<T>(
  script: ScriptContent,
  items: T[],
  changeOf: (item: T) => Pick<ScriptChange, "action" | "stepId">,
): T[] {
  const place = (item: T) => {
    const { action, stepId } = changeOf(item);
    const at = script.steps.findIndex((s) => s.id === stepId);
    return (at < 0 ? script.steps.length : at) * 2 + (action === "add_step" ? 1 : 0);
  };
  return [...items].sort((a, b) => place(a) - place(b));
}

/** The script with several changes in it, and what each one did, in script order. Pure. */
export function applyChanges<T extends ScriptChange>(
  script: ScriptContent,
  changes: T[],
): {
  content: ScriptContent;
  applied: { change: T; stepId: string; title: string; before: string[]; after: string[] }[];
} {
  let content = script;
  // applyChange puts a new step directly after the named one. The second new step at the same place
  // goes after the first, so the two keep their order.
  const lastNewStep = new Map<string, string>();
  const applied = inScriptOrder(script, changes, (change) => change).map((change) => {
    const after = change.action === "add_step" ? lastNewStep.get(change.stepId) : undefined;
    const result = applyChange(content, { ...change, stepId: after ?? change.stepId });
    if (change.action === "add_step") lastNewStep.set(change.stepId, result.stepId);
    content = result.content;
    return {
      change,
      stepId: result.stepId,
      title: result.title,
      before: result.before,
      after: result.after,
    };
  });
  return { content, applied };
}

type StoredChange = {
  doubt_type: string;
  step_id: string;
  /** Missing in versions made before several suggestions could be promoted together. */
  step_title?: string;
  added_lines: string[];
  step_before: string[];
  step_after: string[];
};

/** What a script version changed, from any shape it was saved in: nothing, one change, or a list of them. Pure. */
export function storedChanges(
  change: StoredChange | { changes: StoredChange[] } | null,
): StoredChange[] {
  if (!change) return [];
  return "changes" in change ? change.changes : [change];
}

async function toViews(rows: ProposalRow[]): Promise<ProposalView[]> {
  if (rows.length === 0) return [];
  const versions = [...new Set(rows.map((r) => r.script_version))];
  const scripts = new Map(
    (
      must(
        await db().from("script_version").select("version, content").in("version", versions),
      ) as { version: number; content: ScriptContent }[]
    ).map((s) => [s.version, s.content]),
  );
  const links = await allRows<{ proposal_id: string; call_id: string; doubt_id: string }>(
    (from, to) =>
      db()
        .from("script_proposal_call")
        .select("proposal_id, call_id, doubt_id")
        .in(
          "proposal_id",
          rows.map((r) => r.id),
        )
        .order("doubt_id")
        .range(from, to),
  );
  const doubtIds = links.map((l) => l.doubt_id);
  const doubtRows = doubtIds.length
    ? (must(
        await db()
          .from("call_doubt")
          .select("id, quote, after_step, is_simulated")
          .in("id", doubtIds),
      ) as { id: string; quote: string | null; after_step: string | null; is_simulated: boolean }[])
    : [];
  const callIds = [...new Set(links.map((l) => l.call_id))];
  const calls = callIds.length
    ? (must(await db().from("sales_call").select("id, firm_id").in("id", callIds)) as {
        id: string;
        firm_id: string;
      }[])
    : [];
  const doubtById = new Map(doubtRows.map((d) => [d.id, d]));
  const firmByCall = new Map(calls.map((c) => [c.id, c.firm_id]));

  return rows.map((p) => {
    const script = scripts.get(p.script_version)!;
    const shownLines = p.final_lines ?? p.proposed_lines;
    const applied = applyChange(script, {
      doubtType: p.doubt_type,
      action: p.action,
      stepId: p.step_id,
      lines: shownLines,
    });
    const entry = playbookDoubt(p.doubt_type, script);
    const evidence = links
      .filter((l) => l.proposal_id === p.id)
      .map((l) => {
        const d = doubtById.get(l.doubt_id);
        return {
          callId: l.call_id,
          firmId: firmByCall.get(l.call_id) ?? null,
          isSimulated: d?.is_simulated ?? true,
          quote: d?.quote ?? null,
          afterStep: d?.after_step ?? null,
        };
      });
    return {
      id: p.id,
      status: p.status === "approved" && p.result_version !== null ? "promoted" : p.status,
      scriptVersion: p.script_version,
      raisedInVersion: p.raised_in_version ?? p.script_version,
      doubtType: p.doubt_type,
      doubt: doubtLabel(p.doubt_type, script),
      action: p.action,
      step: {
        id: applied.stepId,
        title: applied.title,
        currentLines: applied.before,
        proposedLines: applied.after,
      },
      addedLines: shownLines,
      wordingSource: p.wording_source,
      wordingNote: p.wording_note,
      approvedAnswer: entry
        ? {
            text: entry.answer,
            sourceUrl: entry.sourceUrl ?? null,
            needsCapzy: entry.needsCapzy === true,
          }
        : null,
      reason: p.reason,
      counts: {
        callsRaised: p.calls_raised,
        callsAnalysed: p.calls_analysed,
        simulatedCallsRaised: p.simulated_calls_raised,
        simulatedCallsAnalysed: p.simulated_calls_analysed,
        threshold: p.threshold,
      },
      countsText: countsText(p),
      simulatedOnly: p.simulated_calls_raised === p.calls_raised,
      evidence,
      createdAt: p.created_at,
      decision:
        p.status === "open"
          ? null
          : {
              by: p.decided_by,
              at: p.decided_at,
              reason: p.decision_reason,
              finalLines: p.final_lines,
              edited: p.edited === true,
              resultVersion: p.result_version,
            },
    };
  });
}

async function mainVersions(line: string): Promise<number[]> {
  return (
    must(await db().from("script_version").select("version").eq("line", line)) as {
      version: number;
    }[]
  ).map((v) => v.version);
}

/** For the badge. In-app only: the tool sends no email, no SMS and no push message to anyone. */
export async function openProposalsCount(deps: Pick<LearningDeps, "line"> = {}): Promise<number> {
  const versions = await mainVersions(deps.line ?? "main");
  if (versions.length === 0) return 0;
  const { count, error } = await db()
    .from("script_proposal")
    .select("id", { count: "exact", head: true })
    .eq("status", "open")
    .in("script_version", versions);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** For the review page: the open suggestions, the one with the most calls first. */
export async function openProposals(
  deps: Pick<LearningDeps, "line"> = {},
): Promise<ProposalView[]> {
  const versions = await mainVersions(deps.line ?? "main");
  if (versions.length === 0) return [];
  const rows = must(
    await db()
      .from("script_proposal")
      .select("*")
      .eq("status", "open")
      .in("script_version", versions)
      .order("calls_raised", { ascending: false })
      .order("created_at"),
  ) as ProposalRow[];
  return toViews(rows);
}

/** For the review page: the approved suggestions that wait to be promoted, in script order. */
export async function approvedProposals(
  deps: Pick<LearningDeps, "line"> = {},
): Promise<ProposalView[]> {
  const versions = await mainVersions(deps.line ?? "main");
  if (versions.length === 0) return [];
  const rows = must(
    await db()
      .from("script_proposal")
      .select("*")
      .eq("status", "approved")
      .is("result_version", null)
      .in("script_version", versions)
      .order("calls_raised", { ascending: false })
      .order("created_at")
      .order("id"),
  ) as ProposalRow[];
  if (rows.length === 0) return [];
  // The database keeps every waiting approval on the newest version, so they share one script.
  const script = await scriptContent(rows[0].script_version);
  return toViews(
    inScriptOrder(script, rows, (row) => ({ action: row.action, stepId: row.step_id })),
  );
}

/** Every suggestion with its decision, newest first: the record of what was suggested, approved, changed or rejected. */
export async function allProposals(deps: Pick<LearningDeps, "line"> = {}): Promise<ProposalView[]> {
  const versions = await mainVersions(deps.line ?? "main");
  if (versions.length === 0) return [];
  return toViews(
    must(
      await db()
        .from("script_proposal")
        .select("*")
        .in("script_version", versions)
        .order("created_at", { ascending: false }),
    ) as ProposalRow[],
  );
}

export async function getProposal(id: string): Promise<ProposalView | null> {
  const row = must(
    await db().from("script_proposal").select("*").eq("id", id).maybeSingle(),
  ) as ProposalRow | null;
  return row ? (await toViews([row]))[0] : null;
}

// ---- deciding --------------------------------------------------------------------------------------

export type DecisionError =
  | "sales_lead_only"
  | "proposal_not_found"
  | "proposal_closed"
  | "script_changed"
  | "already_promoted"
  | "nothing_approved"
  | "suggestions_undecided"
  | "approvals_changed"
  | "text_required"
  | "reason_required"
  | "failed";
export type ApproveResult =
  | {
      ok: true;
      /** False when someone had approved it a moment earlier: their wording stands. */
      approved: boolean;
      approvedBy: string;
    }
  | { ok: false; error: DecisionError; message: string };
export type WithdrawResult =
  | { ok: true; /** False when it was open already. */ withdrawn: boolean }
  | { ok: false; error: DecisionError; message: string };
export type PromoteResult =
  | {
      ok: true;
      version: number;
      /** False when someone had promoted the same suggestions a moment earlier: this is their version. */
      created: boolean;
      promotedBy: string;
      /** What the version added, as saved, in script order. */
      added: { stepTitle: string; lines: string[] }[];
    }
  | { ok: false; error: DecisionError; message: string };
export type RejectResult =
  | { ok: true; rejected: boolean; rejectedBy: string }
  | { ok: false; error: DecisionError; message: string };

const MESSAGES: Record<DecisionError, string> = {
  sales_lead_only: "Only a sales lead can decide on a script change. Nothing was changed.",
  proposal_not_found: "This suggestion was not found.",
  proposal_closed: "This suggestion was already decided. Nothing was changed.",
  script_changed:
    "A newer script version was started in the meantime. Nothing was changed; look at the page again.",
  already_promoted: "This suggestion is already part of a script version and cannot be changed.",
  nothing_approved: "No approved suggestion is waiting. Nothing was changed.",
  // Used when the database did not say how many; otherwise undecidedText.
  suggestions_undecided: "Decide the remaining suggestions to promote.",
  approvals_changed:
    "The approved suggestions changed since you opened this page. Nothing was promoted. Look at the list again.",
  text_required: "Write the words the salesperson should say before approving.",
  reason_required: "Give a short reason for rejecting.",
  failed: "The decision was NOT saved.",
};

function decisionError(message: string): { ok: false; error: DecisionError; message: string } {
  const known = (Object.keys(MESSAGES) as DecisionError[]).find(
    (k) => k !== "failed" && message.includes(k),
  );
  return known
    ? { ok: false, error: known, message: MESSAGES[known] }
    : { ok: false, error: "failed", message: `${MESSAGES.failed} ${message}` };
}

/** The sales lead's own wording as spoken lines: one per line of text, without the quotes around it or doubled spaces. Pure. */
export function editedLines(editedText?: string | string[] | null): string[] {
  return (Array.isArray(editedText) ? editedText : (editedText ?? "").split(/\r?\n/))
    .map((l) => l.trim().replace(/^"|"$/g, "").replace(/\s+/g, " "))
    .filter((l) => l.length > 0);
}

/**
 * The sales lead approves one suggestion, with its final wording. The script in use does not change:
 * the approval waits until promoteApproved puts it into a version.
 * `editedText`: the lead's own wording, one spoken sentence per line (or a list). Without it the proposed words are used.
 * Two leads pressing at once: the first decision and its wording stand, the second gets approved = false.
 */
export async function approveProposal(
  id: string,
  actor: LearningActor,
  editedText?: string | string[] | null,
): Promise<ApproveResult> {
  if (actor.role !== "sales_lead") return decisionError("sales_lead_only");
  const row = must(
    await db().from("script_proposal").select("*").eq("id", id).maybeSingle(),
  ) as ProposalRow | null;
  if (!row) return decisionError("proposal_not_found");

  const edited = editedLines(editedText);
  const lines = edited.length > 0 ? edited : row.proposed_lines;
  const wasEdited =
    edited.length > 0 && JSON.stringify(edited) !== JSON.stringify(row.proposed_lines);
  if (lines.length === 0 && row.status === "open") return decisionError("text_required");

  const { data, error } = await db().rpc("approve_suggestion", {
    p_id: id,
    p_actor: actor.name,
    p_role: actor.role,
    p_final_lines: lines,
    p_edited: wasEdited,
  });
  if (error) return decisionError(error.message);
  const done = data as { approved: boolean; approved_by: string };
  return { ok: true, approved: done.approved, approvedBy: done.approved_by };
}

/** The sales lead takes an approval back: the suggestion is open again. Refused once it is part of a version. */
export async function withdrawApproval(id: string, actor: LearningActor): Promise<WithdrawResult> {
  if (actor.role !== "sales_lead") return decisionError("sales_lead_only");
  const { data, error } = await db().rpc("withdraw_approval", {
    p_id: id,
    p_actor: actor.name,
    p_role: actor.role,
  });
  if (error) return decisionError(error.message);
  return { ok: true, withdrawn: (data as { withdrawn: boolean }).withdrawn };
}

/**
 * The sales lead promotes every approved suggestion together: ONE new script version holds them all,
 * with who, when, what changed and why. The version before it is not touched. New calls use the newest
 * version; calls keep the version they started with.
 * `shown`: the version and the suggestions with their wording as the lead saw them. The database
 * compares them with what waits, and changes nothing when they differ.
 * Refused while a suggestion of that version is open, also one that came after the page was read: the
 * message says how many are left.
 * Pressing twice, or two leads pressing at once, gives one new version: the second press gets the same
 * version back with created = false.
 */
export async function promoteApproved(
  actor: LearningActor,
  shown: { baseVersion: number; suggestions: { id: string; lines: string[] }[] },
): Promise<PromoteResult> {
  if (actor.role !== "sales_lead") return decisionError("sales_lead_only");
  if (shown.suggestions.length === 0) return decisionError("nothing_approved");
  // Whatever their status: after a second press they are promoted already, and the database answers
  // with the finished version.
  const rows = must(
    await db()
      .from("script_proposal")
      .select("*")
      .in(
        "id",
        shown.suggestions.map((s) => s.id),
      ),
  ) as ProposalRow[];
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const changes: (ScriptChange & { id: string })[] = [];
  for (const { id, lines } of shown.suggestions) {
    const row = rowById.get(id);
    if (!row) return decisionError("approvals_changed");
    changes.push({ id, doubtType: row.doubt_type, action: row.action, stepId: row.step_id, lines });
  }
  const base = must(
    await db()
      .from("script_version")
      .select("content")
      .eq("version", shown.baseVersion)
      .maybeSingle(),
  ) as { content: ScriptContent } | null;
  if (!base) return decisionError("script_changed");

  const { content, applied } = applyChanges(base.content, changes);
  const { data, error } = await db().rpc("promote_approved", {
    p_base: shown.baseVersion,
    p_actor: actor.name,
    p_role: actor.role,
    p_content: content,
    p_changes: applied.map(({ change, stepId, title, before, after }) => ({
      proposal_id: change.id,
      doubt_type: change.doubtType,
      action: change.action,
      step_id: stepId,
      step_title: title,
      added_lines: change.lines,
      step_before: before,
      step_after: after,
    })),
    p_summary: applied
      .map(({ change, title }) => {
        const label = doubtLabel(change.doubtType, base.content);
        return change.action === "add_line"
          ? `Step "${title}": added an answer to the doubt "${label}".`
          : `New step "${title}": an answer to the doubt "${label}".`;
      })
      .join(" "),
  });
  if (error) {
    const refusal = decisionError(error.message);
    if (refusal.error === "suggestions_undecided" && /^[1-9]\d*$/.test(error.hint ?? ""))
      return { ...refusal, message: undecidedText(Number(error.hint)) };
    return refusal;
  }
  const done = data as { version: number; created: boolean; promoted_by: string };
  // Read back, so the confirmation lists what was saved and not what was sent.
  const saved = must(
    await db()
      .from("script_version")
      .select("content, change")
      .eq("version", done.version)
      .single(),
  ) as { content: ScriptContent; change: Parameters<typeof storedChanges>[0] };
  return {
    ok: true,
    version: done.version,
    created: done.created,
    promotedBy: done.promoted_by,
    added: storedChanges(saved.change).map((change) => ({
      stepTitle:
        change.step_title ??
        saved.content.steps.find((s) => s.id === change.step_id)?.title ??
        change.step_id,
      lines: change.added_lines,
    })),
  };
}

/** The sales lead rejects, with a reason. The same doubt is not suggested again for this script version. */
export async function rejectProposal(
  id: string,
  actor: LearningActor,
  reason: string,
): Promise<RejectResult> {
  if (actor.role !== "sales_lead") return decisionError("sales_lead_only");
  const { data, error } = await db().rpc("reject_proposal", {
    p_id: id,
    p_actor: actor.name,
    p_role: actor.role,
    p_reason: reason.trim().slice(0, 500),
  });
  if (error) return decisionError(error.message);
  const done = data as { rejected: boolean; rejected_by: string };
  return { ok: true, rejected: done.rejected, rejectedBy: done.rejected_by };
}
