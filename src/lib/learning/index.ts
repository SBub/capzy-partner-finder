/**
 * Learning from calls. What each file holds:
 *   settings.ts      every limit, and the simulator's rule in plain words
 *   doubts.ts        the fixed list of doubt types (the playbook's doubts-and-answers)
 *   personas.ts      the five made-up accountants and how one is chosen for a call
 *   conversation.ts  the simulated conversation, built from the firm's script steps (pure)
 *   webhook.ts       the transcript webhook: signature, store once, reject with a reason
 *   simulate.ts      writes one simulated conversation and delivers it through the webhook
 *   analyse.ts       the analysis: one model call, quotes verified in code, retry-safe
 *   proposals.ts     the suggestion for the sales lead, approve (script version 2), reject
 *   group.ts         "Simulate the list" and its reset
 *   queries.ts       what the screens read
 *
 * The simulation proves the pipeline, not the insight.
 *
 * Exported here: what the pages read. Everything else is imported from its own file.
 */
export { LEARNING_SETTINGS, SIMULATOR_RULE_TEXT } from "./settings";
export { openProposalsCount, openProposals, allProposals, type ProposalView } from "./proposals";
export { simulationProgress, type SimulationProgress } from "./group";
export { getCallLearning, versionComparison, type VersionComparison } from "./queries";
