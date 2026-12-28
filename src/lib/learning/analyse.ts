import type { ScriptContent } from "../contracts";
import { db, must } from "../db";
import { parseModelText, verifyQuote, type SavedPage } from "../extract/verify";
import { assembleScript } from "../playbook/sheet";
import { speakerRole, type TranscriptLine } from "./conversation";
import {
  AnalyseAnswer,
  analyseSystem,
  analyseUserMessage,
  doubtListText,
  modelFor,
  modelName,
  type LearningDeps,
} from "./llm";
import { LEARNING_SETTINGS } from "./settings";
import type { Steps } from "./steps";

export type VerifiedDoubt = {
  doubt_type: string;
  quote: string;
  line_index: number;
  after_step: string | null;
  answered: boolean;
};

/**
 * The safety net between the model and the database. The model is never the source of truth:
 *   * the answer must have exactly the agreed shape (an extra field such as "approve" makes it unusable);
 *   * every quote must be an exact piece of a line the ACCOUNTANT said in the stored transcript
 *     (the same check as for website quotes, src/lib/extract/verify.ts); a doubt whose quote is not
 *     there is dropped and counted;
 *   * the step id must be one of the call's script steps, and where the transcript itself says which
 *     step the salesperson had just spoken, that is used instead of the model's word.
 * Pure: no database, no model.
 */
export function verifyAnalysis(
  answer: unknown,
  lines: TranscriptLine[],
  stepIds: string[],
  salespersonName?: string | null,
): { ok: true; doubts: VerifiedDoubt[]; rejected: number } | { ok: false; reason: string } {
  const parsed = AnalyseAnswer.safeParse(answer);
  if (!parsed.success)
    return { ok: false, reason: "the model's answer did not have the agreed shape" };

  const accountantLines: SavedPage[] = lines.flatMap((l, i) =>
    speakerRole(l.speaker, salespersonName) === "accountant"
      ? [{ number: i + 1, url: "", snapshotId: "", text: l.text }]
      : [],
  );
  const stepBefore = (lineNumber: number): string | null => {
    for (let i = lineNumber - 2; i >= 0; i--) {
      if (speakerRole(lines[i].speaker, salespersonName) === "salesperson")
        return lines[i].step && stepIds.includes(lines[i].step!) ? lines[i].step! : null;
    }
    return null;
  };

  const doubts: VerifiedDoubt[] = [];
  let rejected = 0;
  for (const d of parsed.data.doubts) {
    // The line the model names first; if the quote is in another line of the accountant, that line counts.
    const found =
      verifyQuote(d.quote, d.line, accountantLines) ??
      accountantLines.map((p) => verifyQuote(d.quote, p.number, [p])).find((e) => e !== null) ??
      null;
    if (!found) {
      rejected++;
      continue;
    }
    if (doubts.some((k) => k.doubt_type === d.type && k.line_index === found.page.number)) continue;
    doubts.push({
      doubt_type: d.type,
      quote: found.quote,
      line_index: found.page.number,
      after_step:
        stepBefore(found.page.number) ?? (stepIds.includes(d.after_step) ? d.after_step : null),
      answered: d.answered,
    });
  }
  return { ok: true, doubts, rejected };
}

/** What became of one run. not_claimed: finished already, out of attempts, or another run has it. */
export type AnalysisOutcome = "analysed" | "failed" | "not_claimed";
type Answer = { ok: true; text: string } | { ok: false; reason: string };

const NO_TEXT = "The transcript text is no longer stored.";
const didNotWork = (reason: string) => `The analysis did not work: ${reason}.`;

/** The call, its own script version's steps and the stored words, or why they cannot be read. */
async function loadCall(callId: string) {
  const row = must(
    await db().from("call_transcript").select("lines").eq("call_id", callId).maybeSingle(),
  ) as { lines: TranscriptLine[] | null } | null;
  if (!row?.lines) return { ok: false as const, reason: NO_TEXT };
  const call = must(
    await db().from("sales_call").select("actor, script_version").eq("id", callId).maybeSingle(),
  ) as { actor: string; script_version: number } | null;
  if (!call) return { ok: false as const, reason: "The call no longer exists." };
  const script = must(
    await db().from("script_version").select("content").eq("version", call.script_version).single(),
  ) as { content: ScriptContent };
  const steps = assembleScript(script.content, { askForNames: [], askOnCall: [] }).steps.map(
    (s) => ({ id: s.id, say: s.say }),
  );
  return { ok: true as const, actor: call.actor, steps, lines: row.lines };
}

/**
 * Analyses one stored transcript: one model call, then the checks, then one save. It runs in the
 * background worker, never inside a request, and is safe to start any number of times: the claim in the
 * database lets one run work, a finished analysis is never redone, and a run that dies lets go by itself
 * after LEARNING_SETTINGS.claimSeconds. A problem becomes status "failed" with its reason.
 *
 * The runner keeps what a step returns, so no step returns the transcript. The model's answer, with its
 * short quotes, is returned.
 */
export async function analyseTranscript(
  callId: string,
  steps: Steps,
  deps: LearningDeps = {},
): Promise<AnalysisOutcome> {
  const claimed = await steps.run("claim", async () => {
    const row = must(
      await db()
        .from("call_transcript")
        .select("status, attempts, text_deleted_at")
        .eq("call_id", callId)
        .maybeSingle(),
    ) as { status: string; attempts: number; text_deleted_at: string | null } | null;
    // claim_transcripts lets a call asked for by id through whatever its attempts, so they are counted here.
    if (
      !row ||
      row.status === "analysed" ||
      row.text_deleted_at ||
      row.attempts >= LEARNING_SETTINGS.analysisMaxAttempts
    )
      return false;
    const rows = must(
      await db().rpc("claim_transcripts", {
        p_limit: 1,
        p_call_id: callId,
        p_lease_seconds: LEARNING_SETTINGS.claimSeconds,
        p_max_attempts: LEARNING_SETTINGS.analysisMaxAttempts,
      }),
    ) as unknown[];
    return rows.length > 0;
  });
  if (!claimed) return "not_claimed";

  let problem: string | null;
  try {
    const answer = await steps.run("ask-model", async (): Promise<Answer> => {
      const call = await loadCall(callId);
      if (!call.ok) return call;
      const model = modelFor("analyse", deps);
      if (!model)
        return {
          ok: false,
          reason: "OPENROUTER_API_KEY is not set, so the transcript was not analysed.",
        };
      const reply = await model({
        system: analyseSystem(doubtListText()),
        user: analyseUserMessage(call.steps, call.lines),
      });
      return reply.ok ? reply : { ok: false, reason: didNotWork(reply.reason) };
    });
    problem = answer.ok
      ? await steps.run("verify-and-save", () => verifyAndSave(callId, answer.text))
      : answer.reason;
  } catch (error) {
    // An error that outlived the step's own retries.
    problem = didNotWork(error instanceof Error ? error.message : "unknown error");
  }
  if (problem === null) return "analysed";
  const reason = problem.slice(0, 300);
  await steps.run("fail", async () => {
    must(await db().rpc("fail_analysis", { p_call_id: callId, p_reason: reason }));
    return null;
  });
  return "failed";
}

/** Checks the model's answer against the stored words and saves it. Returns the problem, or null when it is saved. */
async function verifyAndSave(callId: string, text: string): Promise<string | null> {
  const call = await loadCall(callId);
  if (!call.ok) return call.reason;
  const json = parseModelText(text);
  if (!json.ok) return didNotWork(json.reason);
  const stepIds = [...call.steps.map((s) => s.id), "find_out"];
  const checked = verifyAnalysis(json.answer, call.lines, stepIds, call.actor);
  if (!checked.ok) return didNotWork(checked.reason);
  // In the same transaction the database writes down that the suggestions of this version need a check.
  must(
    await db().rpc("save_analysis", {
      p_call_id: callId,
      p_doubts: checked.doubts,
      p_rejected: checked.rejected,
      p_model: modelName(),
    }),
  );
  return null;
}
