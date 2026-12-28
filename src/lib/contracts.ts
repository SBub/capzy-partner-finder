/**
 * The agreed function signatures between the parts of the app.
 * Each part implements its own functions and imports the others only through these shapes.
 *
 *   src/lib/search    startSearch, runSearchStep, getSearchRun
 *   src/lib/extract   extractFirm
 *   src/lib/pick      pickGroup, currentGroup
 *   src/lib/playbook  ensureSeed, currentScript, callSheet
 *   src/lib/checks    runChecks
 */
import type { SectorId } from "./facts";

// ---- search (src/lib/search/index.ts) ------------------------------------
export type SearchRunView = {
  id: string;
  cityKey: string;
  cityLabel: string;
  status: "running" | "done" | "failed";
  step: string;
  /** Plain words for the screen, e.g. "Reading Companies House: 340 of 958 firms". */
  progressText: string;
  firmsInPool: number;
  /** e.g. ["google_places"] when that key is missing. The screen says what is missing. */
  missingSources: string[];
  error: string | null;
};
export type StartSearch = (
  cityLabel: string,
  actor: string,
) => Promise<{ runId: string; alreadyRunning: boolean }>;
/** Does one bounded piece of work (default about 20 seconds), saves progress, returns. Safe to call twice at once. */
export type RunSearchStep = (runId: string, budgetMs?: number) => Promise<SearchRunView>;
export type GetSearchRun = (cityKey: string) => Promise<SearchRunView | null>;
export type CityKey = (cityLabel: string) => string;

// ---- extract (src/lib/extract/index.ts) ----------------------------------
/** Fetch the firm's own website, save page_snapshot rows, ask the fixed questions, save only quote-verified facts, set firm.size_label. */
export type ExtractFirm = (firmId: string) => Promise<{ ok: boolean; reason?: string }>;

// ---- pick (src/lib/pick/index.ts) ----------------------------------------
/** Creates group number `expectedSeq` for the city, or returns the one that already exists. */
export type PickGroup = (
  cityKey: string,
  expectedSeq: number,
  actor: string,
) => Promise<{ groupId: string; created: boolean }>;
export type GroupView = {
  groupId: string;
  cityKey: string;
  seq: number;
  rulesVersion: number;
  note: string | null;
  members: {
    firmId: string;
    position: number;
    slot: "solo" | "small_team" | "larger_firm" | "not_confirmed";
    reason: string;
  }[];
};
export type CurrentGroup = (cityKey: string) => Promise<GroupView | null>;

// ---- playbook (src/lib/playbook/index.ts) --------------------------------
export type ScriptStep = { id: string; title: string; text: string };
export type Doubt = {
  id: string;
  doubt: string;
  answer: string;
  sourceUrl?: string;
  needsCapzy?: boolean;
};
export type ScriptContent = {
  steps: ScriptStep[];
  doubts: Doubt[];
  whenIfSomeoneElseAnswers: string;
};
export type ScriptVersionView = {
  version: number;
  content: ScriptContent;
  changeSummary: string | null;
  approvedBy: string;
  approvedAt: string;
};
/** Inserts script version 1 and list rules versions 1 to 3 if they are missing. Safe to call on every request. */
export type EnsureSeed = () => Promise<void>;
export type CurrentScript = () => Promise<ScriptVersionView>;
export type CallSheet = {
  firmId: string;
  /** Who to ask for, each with the Companies House link it came from. Empty when unknown. */
  askFor: { name: string; role: string; sourceUrl: string }[];
  askForNote: string;
  /** The true reason for the call, built only from saved facts. */
  openingReason: string;
  /**
   * One sentence to open with, written from a quote on the firm's own website, with that quote and
   * the page it is on. Null when the firm has no saved page or nothing suitable was on it.
   */
  openingLine: { line: string; quote: string; sourceUrl: string } | null;
  goodQuestion: string;
  professionalBody: { name: string | null; note: string; sourceUrl?: string };
  sectorsOnWebsite: SectorId[];
  /**
   * What we could not find in public sources, as questions for the salesperson to ask on the call.
   * A firm is not left out because its website is incomplete; the call fills the gap.
   */
  askOnCall: {
    topic: "sectors" | "team_size" | "finance_offer" | "professional_body" | "is_practice";
    question: string;
  }[];
};
export type GetCallSheet = (firmId: string) => Promise<CallSheet>;

// ---- checks (src/lib/checks/index.ts) ------------------------------------
export type CheckResult = {
  id: string;
  title: string;
  status: "pass" | "fail" | "not_run";
  detail: string;
  ranAt: string;
};
export type RunChecks = (cityKey: string) => Promise<CheckResult[]>;
