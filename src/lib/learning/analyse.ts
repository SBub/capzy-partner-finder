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
import { refreshProposals } from "./proposals";
import { LEARNING_SETTINGS } from "./settings";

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

type ClaimedTranscript = { call_id: string; lines: TranscriptLine[] | null; attempts: number };

/** One model call for one stored transcript, then the checks, then one save. Never throws: a problem becomes status "failed" with its reason. */
async function analyseOne(
  t: ClaimedTranscript,
  deps: LearningDeps,
): Promise<"analysed" | "failed"> {
  const fail = async (reason: string) => {
    must(await db().rpc("fail_analysis", { p_call_id: t.call_id, p_reason: reason.slice(0, 300) }));
    return "failed" as const;
  };
  try {
    if (!t.lines) return await fail("The transcript text is no longer stored.");
    const call = must(
      await db()
        .from("sales_call")
        .select("actor, script_version")
        .eq("id", t.call_id)
        .maybeSingle(),
    ) as { actor: string; script_version: number } | null;
    if (!call) return await fail("The call no longer exists.");
    const script = must(
      await db()
        .from("script_version")
        .select("content")
        .eq("version", call.script_version)
        .single(),
    ) as { content: ScriptContent };
    const steps = assembleScript(script.content, { askForNames: [], askOnCall: [] }).steps.map(
      (s) => ({ id: s.id, say: s.say }),
    );
    const stepIds = [...steps.map((s) => s.id), "find_out"];

    const model = modelFor("analyse", deps);
    if (!model)
      return await fail("OPENROUTER_API_KEY is not set, so the transcript was not analysed.");
    const reply = await model({
      system: analyseSystem(doubtListText()),
      user: analyseUserMessage(steps, t.lines),
    });
    if (!reply.ok) return await fail(`The analysis did not work: ${reply.reason}.`);
    const json = parseModelText(reply.text);
    if (!json.ok) return await fail(`The analysis did not work: ${json.reason}.`);
    const checked = verifyAnalysis(json.answer, t.lines, stepIds, call.actor);
    if (!checked.ok) return await fail(`The analysis did not work: ${checked.reason}.`);

    must(
      await db().rpc("save_analysis", {
        p_call_id: t.call_id,
        p_doubts: checked.doubts,
        p_rejected: checked.rejected,
        p_model: modelName(),
      }),
    );
    return "analysed";
  } catch (error) {
    try {
      return await fail(
        `The analysis did not work: ${error instanceof Error ? error.message : "unknown error"}.`,
      );
    } catch {
      return "failed"; // the claim runs out by itself and the transcript is picked up again
    }
  }
}

export type ProcessResult = {
  analysed: number;
  failed: number;
  stillWaiting: number;
  expiredDeleted: number;
  proposalsCreated: number;
};

/**
 * The catch-up step: analyses stored transcripts that are waiting, a few at a time.
 *
 * Why it is built this way: the host is serverless, so there is no worker that stays alive. The webhook
 * answers as soon as the transcript is stored and starts this step after its response (best effort: the
 * platform may stop it). So the same step is also run by the call page, the review page and
 * "Simulate the list". Each transcript is claimed in the database before work starts, so two runs at once
 * never analyse the same one; a run that dies lets go by itself after 150 seconds; saving twice keeps the first.
 *
 * `callId`: only this call, and also when it failed three times already (a person asked for it).
 */
export async function processPending(
  opts: { limit?: number; callId?: string } = {},
  deps: LearningDeps = {},
): Promise<ProcessResult> {
  // Old transcripts lose their text here too. There is no scheduler; in production this belongs in a daily job.
  const expiredDeleted = Number(must(await db().rpc("delete_expired_transcripts")) ?? 0);
  const claimed = must(
    await db().rpc("claim_transcripts", {
      p_limit: opts.limit ?? LEARNING_SETTINGS.analyseBatch,
      p_call_id: opts.callId ?? null,
      p_max_attempts: LEARNING_SETTINGS.analysisMaxAttempts,
    }),
  ) as ClaimedTranscript[];

  let analysed = 0;
  let failed = 0;
  for (const t of claimed ?? []) {
    if ((await analyseOne(t, deps)) === "analysed") analysed++;
    else failed++;
  }
  let proposalsCreated = 0;
  if (analysed > 0) {
    try {
      proposalsCreated = (await refreshProposals(deps)).created.length;
    } catch {
      // A suggestion that could not be written now is written by the next run; the analysis is saved.
    }
  }
  const waiting = await db()
    .from("call_transcript")
    .select("call_id", { count: "exact", head: true })
    .eq("status", "received");
  if (waiting.error) throw new Error(waiting.error.message);
  return { analysed, failed, stillWaiting: waiting.count ?? 0, expiredDeleted, proposalsCreated };
}
