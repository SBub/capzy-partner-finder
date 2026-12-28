import { analyseTranscript } from "../learning/analyse";
import { runSuggestionCheck } from "../learning/proposals";
import { LEARNING_SETTINGS } from "../learning/settings";
import type { Steps } from "../learning/steps";
import { inngest } from "./client";
import { ANALYSIS_DUE, SUGGESTIONS_DUE, sendDueWork } from "./due";
import { sweep } from "./sweep";

/**
 * What the job runner calls, by way of /api/inngest. Thin on purpose: the work itself knows nothing of
 * the runner, and the database decides who may do it, so a run that is started twice does no harm.
 *
 * Checkpointing is off for the two that ask a model: every step is a request of its own, so each model
 * call has the full time limit of a request to itself.
 */
const stepsOf = (step: { run: (id: string, work: () => Promise<unknown>) => Promise<unknown> }) =>
  ({ run: (id, work) => step.run(id, work) }) as Steps;

export const analyseTranscriptFunction = inngest.createFunction(
  {
    id: "analyse-transcript",
    triggers: [{ event: ANALYSIS_DUE }],
    concurrency: LEARNING_SETTINGS.analysesAtOnce,
    retries: 2,
    checkpointing: false,
  },
  async ({ event, step }) => {
    const { callId } = event.data as { callId: string };
    const outcome = await analyseTranscript(callId, stepsOf(step));
    // What the same call owes now is the suggestion check of its script version. A failed analysis is
    // left to the sweeper, so that its next attempt comes a little later.
    if (outcome === "analysed") await step.run("send-next", () => sendDueWork({ ref: callId }));
    return { outcome };
  },
);

export const checkSuggestionsFunction = inngest.createFunction(
  {
    id: "check-suggestions",
    triggers: [{ event: SUGGESTIONS_DUE }],
    concurrency: { limit: 1, key: "event.data.scriptVersion" },
    retries: 2,
    checkpointing: false,
  },
  async ({ event, step }) => {
    const { checkId } = event.data as { checkId: string };
    const outcome = await runSuggestionCheck(checkId, stepsOf(step));
    // Asked for again while it ran: once more, now.
    if (outcome === "open") await step.run("send-again", () => sendDueWork({ ref: checkId }));
    return { outcome };
  },
);

export const sweepFunction = inngest.createFunction(
  {
    id: "sweep-background-work",
    triggers: [{ cron: "*/2 * * * *" }],
    concurrency: 1,
    retries: 0, // the next sweep is two minutes away
  },
  ({ step }) => step.run("sweep", () => sweep({ line: "main" })),
);

export const functions = [analyseTranscriptFunction, checkSuggestionsFunction, sweepFunction];
