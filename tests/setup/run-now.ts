import {
  ANALYSIS_DUE,
  sendDueWork,
  type DueEvent,
  type DueTarget,
  type SendEvents,
} from "@/lib/background/due";
import { analyseTranscript, type AnalysisOutcome } from "@/lib/learning/analyse";
import type { LearningDeps } from "@/lib/learning/llm";
import { runSuggestionCheck } from "@/lib/learning/proposals";
import type { Steps } from "@/lib/learning/steps";

/** Runs every step at once. Results go through JSON, as they do in the job runner, which saves them. */
export const runNow: Steps = {
  run: async (_id, work) => {
    const json = JSON.stringify(await work());
    return json === undefined ? undefined : JSON.parse(json);
  },
};

/** What the worker does for one stored transcript: the analysis, then the suggestion check it asked for. */
export async function analyseNow(
  callId: string,
  deps: LearningDeps = {},
): Promise<AnalysisOutcome> {
  const outcome = await analyseTranscript(callId, runNow, deps);
  if (outcome === "analysed") await sendDueWork({ ref: callId }, workerNow(deps));
  return outcome;
}

/** Stands in for the job runner: does the work of every event it is sent, at once, as src/lib/background/functions.ts does. */
export function workerNow(deps: LearningDeps = {}): SendEvents {
  const work = async (event: DueEvent): Promise<void> => {
    if (event.name === ANALYSIS_DUE) {
      await analyseNow(event.data.callId, deps);
    } else if ((await runSuggestionCheck(event.data.checkId, runNow, deps)) === "open") {
      await sendDueWork({ ref: event.data.checkId }, workerNow(deps));
    }
  };
  return async (events) => {
    for (const event of events) await work(event);
  };
}

/** Everything the database says is owed for the target, until nothing is. Ends: a transcript has a limited number of attempts. */
export async function runDueWork(target: DueTarget, deps: LearningDeps = {}): Promise<void> {
  for (let round = 0; round < 20; round++)
    if ((await sendDueWork(target, workerNow(deps))) === 0) return;
  throw new Error("the background work of this test does not end");
}
