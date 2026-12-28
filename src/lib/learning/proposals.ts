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
import { LEARNING_SETTINGS } from "./settings";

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

export type RefreshResult = {
  scriptVersion: number;
  callsAnalysed: number;
  created: string[];
  updated: string[];
};

/**
 * Looks across the analysed calls of the newest script version and writes ONE suggestion per doubt
 * that was raised, and not answered, in at least N calls (LEARNING_SETTINGS.proposalMinCalls).
 * Safe to run any number of times: the database allows one suggestion per version and doubt, so a
 * second run only brings the counts and supporting calls of an open suggestion up to date.
 * No doubt, no suggestion. Nothing here changes the script.
 */
export async function refreshProposals(deps: LearningDeps = {}): Promise<RefreshResult> {
  const minCalls = deps.minCalls ?? LEARNING_SETTINGS.proposalMinCalls;
  const version = await latestScriptVersion(deps.line);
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
      .select("id, doubt_type, status")
      .eq("script_version", version),
  ) as Pick<ProposalRow, "id" | "doubt_type" | "status">[];

  const byType = new Map<string, DoubtRow[]>();
  for (const d of doubts) byType.set(d.doubt_type, [...(byType.get(d.doubt_type) ?? []), d]);
  const result: RefreshResult = {
    scriptVersion: version,
    callsAnalysed: analysed.length,
    created: [],
    updated: [],
  };
  let script: ScriptContent | null = null;

  for (const [type, rows] of byType) {
    if (!isDoubtType(type)) continue;
    // One piece of evidence per call, however often the doubt came up in it.
    const perCall = [...new Map(rows.map((r) => [r.call_id, r])).values()];
    const counts = {
      calls_raised: perCall.length,
      calls_analysed: analysed.length,
      simulated_calls_raised: perCall.filter((r) => r.is_simulated).length,
      simulated_calls_analysed: analysed.filter((a) => a.is_simulated).length,
    };
    let proposal = existing.find((p) => p.doubt_type === type);
    if (!proposal) {
      if (perCall.length < minCalls) continue;
      script ??= await scriptContent(version);
      const where = chooseStep(script, type, perCall);
      const text = await wording(script, type, where.stepId, deps);
      const written = await db()
        .from("script_proposal")
        .upsert(
          {
            script_version: version,
            doubt_type: type,
            step_id: where.stepId,
            action: where.action,
            ...text,
            ...counts,
            threshold: minCalls,
            reason: `Accountants raised "${doubtLabel(type, script)}" in ${perCall.length} of ${analysed.length} analysed calls, and script version ${version} did not answer it.`,
          },
          { onConflict: "script_version,doubt_type", ignoreDuplicates: true },
        )
        .select("id, doubt_type, status");
      // A new script version started between reading "the newest version" and this write: the
      // database refuses a suggestion for the old one. Nothing to suggest there any more; the next
      // refresh counts the doubt under the new version.
      if (written.error?.message.includes("script_changed")) return result;
      const inserted = must(written) as Pick<ProposalRow, "id" | "doubt_type" | "status">[];
      // Empty when another run wrote the same suggestion a moment earlier: that one stands.
      proposal =
        inserted[0] ??
        (must(
          await db()
            .from("script_proposal")
            .select("id, doubt_type, status")
            .eq("script_version", version)
            .eq("doubt_type", type)
            .single(),
        ) as (typeof inserted)[number]);
      if (inserted[0]) result.created.push(proposal.id);
    }
    if (proposal.status !== "open") continue; // decided: the record of what the sales lead saw stays as it was
    must(
      await db()
        .from("script_proposal")
        .update({ ...counts, updated_at: new Date().toISOString() })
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
    if (!result.created.includes(proposal.id)) result.updated.push(proposal.id);
  }
  return result;
}

// ---- reading suggestions ---------------------------------------------------------------------------

export type ProposalView = {
  id: string;
  status: "open" | "approved" | "rejected" | "superseded";
  scriptVersion: number;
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

/** The step as it would read with the new words. Pure. */
export function applyChange(
  script: ScriptContent,
  change: { doubtType: string; action: "add_line" | "add_step"; stepId: string; lines: string[] },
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
      status: p.status,
      scriptVersion: p.script_version,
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
  | "text_required"
  | "reason_required"
  | "failed";
export type ApproveResult =
  | {
      ok: true;
      version: number;
      /** False when someone had approved it a moment earlier: this is their version. */ created: boolean;
      approvedBy: string;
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
    "Another script version was approved after this suggestion was made. Nothing was changed; please look at the suggestions for the new version.",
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
 * The sales lead approves: the next script version is saved as a NEW row, linked to the suggestion,
 * with who, when, what changed and why. The version before it is not touched. New calls use the newest
 * version; calls keep the version they started with.
 * `editedText`: the lead's own wording, one spoken sentence per line (or a list). Without it the proposed words are used.
 * Pressing twice, or two leads pressing at once, gives one new version: the second press gets the same
 * version back with created = false.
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

  const script = await scriptContent(row.script_version);
  const applied = applyChange(script, {
    doubtType: row.doubt_type,
    action: row.action,
    stepId: row.step_id,
    lines,
  });
  const label = doubtLabel(row.doubt_type, script);
  const { data, error } = await db().rpc("approve_proposal", {
    p_id: id,
    p_actor: actor.name,
    p_role: actor.role,
    p_content: applied.content,
    p_final_lines: lines,
    p_edited: wasEdited,
    p_summary:
      row.action === "add_line"
        ? `Step "${applied.title}": added an answer to the doubt "${label}".`
        : `New step "${applied.title}": an answer to the doubt "${label}".`,
    p_change: {
      doubt_type: row.doubt_type,
      action: row.action,
      step_id: applied.stepId,
      added_lines: lines,
      step_before: applied.before,
      step_after: applied.after,
    },
  });
  if (error) return decisionError(error.message);
  const done = data as { version: number; created: boolean; approved_by: string };
  return { ok: true, version: done.version, created: done.created, approvedBy: done.approved_by };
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
