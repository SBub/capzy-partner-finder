import { db, must } from "../db";
import { LEARNING_SETTINGS } from "../learning/settings";
import { backgroundWorkAge, isLate, sendDueWork, type SendEvents } from "./due";

/**
 * One sweep: deletes transcript texts that are past their date, sets aside analyses that died on their
 * last attempt, sends an event again for everything still waiting on one script line, and logs how long
 * the oldest item has waited. The log line is written also when something before it failed.
 */
export async function sweep(opts: { line: string; send?: SendEvents }): Promise<{ sent: number }> {
  let sent = 0;
  let problem: unknown = null;
  try {
    must(await db().rpc("delete_expired_transcripts"));
    must(
      await db().rpc("set_aside_stopped_analyses", {
        p_line: opts.line,
        p_max_attempts: LEARNING_SETTINGS.analysisMaxAttempts,
      }),
    );
    sent = await sendDueWork({ line: opts.line }, opts.send);
  } catch (error) {
    problem = error;
  }
  const age = await backgroundWorkAge(opts.line);
  const entry = JSON.stringify({
    event: "background_work",
    waiting: age.waiting,
    oldestSeconds: age.oldestSeconds,
    setAside: age.setAside,
    sent,
  });
  if (isLate(age)) console.error(entry);
  else console.info(entry);
  if (problem) throw problem;
  return { sent };
}
