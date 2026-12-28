/** Every limit and rule of the learning step, in one place. */
export const LEARNING_SETTINGS = {
  /** A doubt becomes a suggestion when it was raised, and not answered, in at least this many calls of one script version. */
  proposalMinCalls: 3,

  /** A webhook whose timestamp is older (or further ahead) than this is refused. */
  webhookToleranceSeconds: 300,
  maxWebhookBytes: 512_000,
  maxTranscriptLines: 400,
  maxLineChars: 4_000,

  /**
   * "Simulate the list": firms worked on per request, how many conversations are written at the same
   * time, and the time after which a request stops taking new ones.
   */
  simulateBatch: 10,
  simulateAtOnce: 5,
  simulateBudgetMs: 35_000,
  /**
   * One run per list: a request holds the list for this long and the next request of the same run
   * renews it. It must be longer than one request (simulateBudgetMs plus the last firm in work) and
   * the pause before the next one. A run that died blocks the list for at most this long.
   */
  simulationLeaseSeconds: 120,
  /** A call back agreed in a simulated call is set this many days after the call. */
  simulatedCallbackDays: 14,

  /** Transcripts analysed at the same time by the worker. */
  analysesAtOnce: 5,
  /** A failed analysis is tried again by itself up to this many times; after that a person asks for it. */
  analysisMaxAttempts: 3,
  /** How long a run holds its transcript or suggestion check. Longer than the slowest model call with its own retries. */
  claimSeconds: 600,

  /** A request tells the job runner about new work, and waits no longer than this. The sweeper does the rest. */
  notifyTimeoutMs: 2_000,
  /** Background work that has waited longer than this means the worker is stuck: the checks page and the log say so. */
  backgroundWorkLimitSeconds: 300,

  /**
   * THE RULE OF THE SIMULATOR, stated openly: when the script version of the call already answers a doubt,
   * the made-up accountant accepts that answer in `accept` of every `outOf` cases (chosen by a fixed hash,
   * not by chance), and a call in which a doubt was accepted ends one step better.
   * This is a rule we wrote, not something accountants told us. It shows that a new version flows through
   * the whole system; it does not show that the new version works.
   */
  acceptWhenAnswered: { accept: 3, outOf: 4 },

  /** The made-up "not interested" accountant asks not to be called again in one of this many calls. */
  doNotContactOneIn: 3,

  maxProposedLines: 2,
  maxProposedLineChars: 320,
} as const;

/** The sentence every simulated transcript starts with, and every screen can show. */
export const SIMULATED_NOTICE = "Simulated call. Not a real person. Nobody was contacted.";
export const TEMPLATE_NOTICE = "The accountant's lines were written from a template.";
export const SIMULATED_ACCOUNTANT = "Accountant (simulated)";
export const SALESPERSON = "Salesperson";
export const NOTE_SPEAKER = "Note";
export const SIMULATOR_SOURCE = "simulator";

/** Why nothing can be promoted yet: on the Script page beside Promote, and when the database refuses. Pure. */
export const undecidedText = (count: number): string =>
  `Decide the ${count} remaining ${count === 1 ? "suggestion" : "suggestions"} to promote.`;

/** For the Results page: what a comparison of two versions can and cannot tell. */
export const VERSION_SET_TEXT =
  "A version can contain several changes, promoted together. The comparison shows the effect of the whole set, not of one change.";

/** For the screens: the simulator's rule in plain words. */
export const SIMULATOR_RULE_TEXT =
  `Simulated calls follow a rule we wrote: when the script already answers a doubt, the made-up accountant accepts the answer in ${LEARNING_SETTINGS.acceptWhenAnswered.accept} of ${LEARNING_SETTINGS.acceptWhenAnswered.outOf} calls, and such a call ends one step better. ` +
  "So a difference between versions here shows that the system works end to end. It does not show what real accountants will say.";
