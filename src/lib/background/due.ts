import { db, must } from "../db";
import { LEARNING_SETTINGS } from "../learning/settings";
import { inngest } from "./client";

/**
 * What the database says is owed, turned into events for the job runner. The work is recorded in the
 * database together with its cause (see the migration "background_work_outbox"), so an event only wakes
 * the worker up: one that is lost is sent again by the sweeper, one that is sent twice does nothing.
 */
export const ANALYSIS_DUE = "transcript/analysis.due";
export const SUGGESTIONS_DUE = "suggestions/check.due";

/** Ids and a version number only. The words of a call never leave the database this way. */
export type DueEvent =
  | { id: string; name: typeof ANALYSIS_DUE; data: { callId: string } }
  | {
      id: string;
      name: typeof SUGGESTIONS_DUE;
      data: { checkId: string; scriptVersion: number };
    };
export type SendEvents = (events: DueEvent[]) => Promise<unknown>;

type DueRow = {
  kind: "analyse" | "suggest";
  ref: string;
  script_version: number;
  event_id: string;
};

const sendToRunner: SendEvents = (events) => inngest.send(events);

/** A call id or the id of a suggestion check; or everything of one script line. */
export type DueTarget = { ref: string } | { line: string };

/** Sends an event for everything that is due now, in one request. Returns how many. Throws on any error. */
export async function sendDueWork(
  target: DueTarget,
  send: SendEvents = sendToRunner,
): Promise<number> {
  const rows = must(
    await db().rpc("due_work", {
      ...("ref" in target ? { p_ref: target.ref } : { p_line: target.line }),
      p_max_attempts: LEARNING_SETTINGS.analysisMaxAttempts,
    }),
  ) as DueRow[];
  if (rows.length === 0) return 0;
  await send(
    rows.map((row) =>
      row.kind === "analyse"
        ? { id: row.event_id, name: ANALYSIS_DUE, data: { callId: row.ref } }
        : {
            id: row.event_id,
            name: SUGGESTIONS_DUE,
            data: { checkId: row.ref, scriptVersion: row.script_version },
          },
    ),
  );
  return rows.length;
}

/**
 * The same, for use inside a request. The work is already saved, so this never fails the request and
 * never holds it up for long: an event that did not get out is sent by the next sweep.
 */
export async function notifyDueWork(ref: string, send: SendEvents = sendToRunner): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      sendDueWork({ ref }, send),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("the job runner did not answer in time")),
          LEARNING_SETTINGS.notifyTimeoutMs,
        );
      }),
    ]);
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : "unknown error";
    console.warn(`Background work for ${ref} waits for the next sweep: ${reason}`);
  } finally {
    clearTimeout(timer);
  }
}

export type BackgroundWorkAge = {
  /** Transcripts and suggestion checks that are not done, those being worked on included. */
  waiting: number;
  /** How long the oldest of them has waited; null when nothing waits. */
  oldestSeconds: number | null;
  oldestKind: "analyse" | "suggest" | null;
  /** Transcripts whose analysis failed every time: they wait for a person, not for the worker. */
  setAside: number;
};

export async function backgroundWorkAge(line = "main"): Promise<BackgroundWorkAge> {
  const age = must(
    await db().rpc("background_work_age", {
      p_line: line,
      p_max_attempts: LEARNING_SETTINGS.analysisMaxAttempts,
    }),
  ) as {
    waiting: number;
    oldest_seconds: number | null;
    oldest_kind: BackgroundWorkAge["oldestKind"];
    set_aside: number;
  };
  return {
    waiting: age.waiting,
    oldestSeconds: age.oldest_seconds,
    oldestKind: age.oldest_kind,
    setAside: age.set_aside,
  };
}

/** True when the oldest item has waited longer than background work ever should. */
export const isLate = (age: Pick<BackgroundWorkAge, "oldestSeconds">): boolean =>
  (age.oldestSeconds ?? 0) > LEARNING_SETTINGS.backgroundWorkLimitSeconds;

/** "40 seconds", "1 minute", "7 minutes": rounded down. Pure. */
export function waitedText(seconds: number): string {
  const [count, unit] = seconds < 60 ? [seconds, "second"] : [Math.floor(seconds / 60), "minute"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}
