import { STATUS_LABEL, formatDayTimeShort } from "@/lib/queries/format";

/**
 * One practice, one call. A practice can be several companies at one address run by the same people;
 * the database decides for the practice as a whole. This file holds the words shown for those decisions,
 * both when the database refuses a press on Call and, read from the same state, before anyone presses.
 */

/** What the database says about a firm's practice (the row of `practice_status`). */
export type PracticeState = {
  /** The company of the practice with the most recent status change. May be the firm itself. */
  firmId: string;
  name: string | null;
  status: string;
  changedAt: string | null;
  reservedBy: string | null;
  reservedUntil: string | null;
  size: number;
  /** When this was read from the database (ms). The decisions below are taken for that moment. */
  readAtMs: number;
};

export type PracticeBlock = {
  code: "firm_taken" | "called_today" | "practice_already_contacted" | "do_not_contact";
  text: string;
  /** The sister company to open, when the sentence points at it. */
  otherFirmId?: string;
};

export const PRACTICE_WORDS = {
  firm_taken: "Someone is calling another company of this practice right now.",
  called_today: "This practice was called today with no answer. Try again tomorrow.",
  practice_already_contacted:
    "Another company of this practice has already been contacted. Open that firm to see the result.",
  do_not_contact:
    "Do not contact: this firm, or another company of the same practice, asked us to stop.",
} as const;

type DbError = { message: string; details?: string | null; hint?: string | null };

/**
 * The sentence for a refusal by `start_call` that is about a SISTER company.
 * Null when the refusal is about the firm itself (or is something else): the caller keeps its own words for that.
 */
export function sisterRefusal(error: DbError, firmId: string): PracticeBlock | null {
  const other = (error.details ?? "").trim();
  const isSister = other !== "" && other !== firmId;
  if (error.message.includes("practice_already_contacted")) {
    return {
      code: "practice_already_contacted",
      text: PRACTICE_WORDS.practice_already_contacted,
      otherFirmId: other || undefined,
    };
  }
  if (error.message.includes("firm_taken") && isSister)
    return { code: "firm_taken", text: PRACTICE_WORDS.firm_taken };
  if (error.message.includes("called_today") && isSister)
    return { code: "called_today", text: PRACTICE_WORDS.called_today };
  return null;
}

const UK_DAY = new Intl.DateTimeFormat("en-GB", { dateStyle: "short", timeZone: "Europe/London" });

/**
 * The same decisions, taken from the saved state before anyone presses Call, in the order the database checks them.
 * Only about a sister company: what blocks the firm itself is already known from its own status.
 * `ownReserved` says the live reservation is on this firm, not on a sister.
 */
export function sisterBlock(
  state: PracticeState | null,
  firmId: string,
  ownReserved: boolean,
): PracticeBlock | null {
  if (!state || state.size < 2) return null;
  const nowMs = state.readAtMs;
  const held =
    !!state.reservedBy && !!state.reservedUntil && new Date(state.reservedUntil).getTime() > nowMs;
  if (held && !ownReserved) return { code: "firm_taken", text: PRACTICE_WORDS.firm_taken };
  if (state.firmId === firmId) return null;
  if (state.status === "do_not_contact")
    return { code: "do_not_contact", text: PRACTICE_WORDS.do_not_contact };
  if (["call_back", "joined", "not_interested"].includes(state.status)) {
    return {
      code: "practice_already_contacted",
      text: PRACTICE_WORDS.practice_already_contacted,
      otherFirmId: state.firmId,
    };
  }
  if (
    state.status === "no_answer" &&
    state.changedAt &&
    UK_DAY.format(new Date(state.changedAt)) === UK_DAY.format(new Date(nowMs))
  ) {
    return { code: "called_today", text: PRACTICE_WORDS.called_today };
  }
  return null;
}

/** "No answer, 28 Dec 14:10" */
export function practiceStatusText(state: PracticeState): string {
  const label = STATUS_LABEL[state.status] ?? state.status;
  return state.changedAt ? `${label}, ${formatDayTimeShort(state.changedAt)}` : label;
}
