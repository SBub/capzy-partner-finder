import { STATUS_LABEL } from "@/lib/queries/format";
import { displayActor } from "@/lib/auth/actor-name";
import type { CallResult } from "./options";

/**
 * The pure rules of the call actions: what a refusal by the database means in words, what a result needs
 * before it is saved, and which firm comes next. No database and no request here, so each rule has a test.
 */

/** The firm's own status row, as far as the wording of a refused call needs it. */
export type OwnStatus = {
  status: string;
  reserved_by: string | null;
  reserved_until: string | null;
  callback_owner: string | null;
};

/**
 * Words for a refusal by `start_call` that is about the firm itself (a sister company is handled before this).
 * `status` is the firm's status row when it could be read: it lets "taken" name the person or the result.
 */
export function explainStartRefusal(
  message: string,
  status: OwnStatus | null,
  nowMs: number,
): string {
  if (message.includes("called_today"))
    return "Nobody answered earlier today. This firm can be called again tomorrow.";
  if (message.includes("firm_taken")) {
    if (status) {
      if (!["new", "no_answer", "call_back"].includes(status.status)) {
        return `This firm is already marked "${STATUS_LABEL[status.status] ?? status.status}", so it can't be called.`;
      }
      if (
        status.reserved_by &&
        status.reserved_until &&
        new Date(status.reserved_until).getTime() > nowMs
      ) {
        return `${displayActor(status.reserved_by)} is already calling this firm.`;
      }
      if (status.status === "call_back" && status.callback_owner) {
        return `This call back belongs to ${displayActor(status.callback_owner)}.`;
      }
    }
    return "Someone else is already calling this firm.";
  }
  if (message.includes("do_not_contact"))
    return "This firm, or another company of the same practice, asked not to be contacted. It can't be called.";
  if (message.includes("do_not_call"))
    return "This firm's number is on the official do not call lists. It can't be called.";
  if (message.includes("firm_not_found")) return "This firm is no longer in the list.";
  if (message.includes("actor_required")) return "We don't know your name. Please sign in again.";
  return `The call could not be started and nothing was saved: ${message}`;
}

/** Words for a refusal by `set_recording`. */
export function explainRecordingRefusal(message: string): string {
  if (message.includes("recording_already_answered"))
    return "The recording answer was already saved for this call and can't be changed.";
  if (message.includes("not_your_call"))
    return "Only the person who started this call can save the recording answer.";
  if (message.includes("call_closed"))
    return "This call is already closed, so the recording answer can't be saved.";
  if (message.includes("call_not_found")) return "This call was not found.";
  return `The recording answer was NOT saved: ${message}`;
}

/** Words for a refusal by `record_result`. */
export function explainResultRefusal(message: string): string {
  if (message.includes("result_already_saved"))
    return "A result was already saved for this call. Nothing was changed.";
  if (message.includes("not_your_call"))
    return "Only the person who started this call can save its result.";
  if (message.includes("callback_date_required")) return "Choose a date for the call back.";
  if (message.includes("call_not_found")) return "This call was not found.";
  if (message.includes("do_not_contact is permanent"))
    return "This firm is marked do not contact. Its status can't change.";
  return `The result was NOT saved: ${message}`;
}

/**
 * The moment of a call back from the date typed in the form ("2030-01-31"): 09:00 UTC on that day.
 * A date counts as past only once that moment is more than a day ago, so today is accepted at any hour.
 */
export function callbackMoment(
  dateText: string,
  nowMs: number,
): { at: string } | { error: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateText)) return { error: "Choose a date for the call back." };
  const date = new Date(`${dateText}T09:00:00Z`);
  if (Number.isNaN(date.getTime())) return { error: "Choose a date for the call back." };
  if (date.getTime() < nowMs - 24 * 60 * 60 * 1000)
    return { error: "The call back date is in the past." };
  return { at: date.toISOString() };
}

/**
 * No recording means no transcript, so the short notes are the only record of the conversation.
 * The same holds when the recording question was never answered: that call counts as not recorded.
 * "No answer" needs no doubt: nobody spoke.
 */
export function mainDoubtMissing(
  recording: string,
  result: CallResult,
  mainDoubt: string,
): boolean {
  return recording !== "agreed" && result !== "no_answer" && !mainDoubt;
}

/** What the salesperson typed, as saved with the result. Null when nothing was typed. */
export function resultNotes(typed: {
  text: string;
  theirQuestions: string;
}): Record<string, string> | null {
  const notes: Record<string, string> = {};
  if (typed.text) notes.text = typed.text;
  if (typed.theirQuestions) notes.their_questions = typed.theirQuestions;
  if (Object.keys(notes).length === 0) return null;
  notes.source = "salesperson_notes";
  return notes;
}

/**
 * The firm to open after saving a result: the next one down the list that nobody has touched (status "new",
 * not reserved now); from the end of the list, back to the first one still free. Null: none is free.
 */
export function nextFreeFirm(
  members: { firm_id: string; position: number }[],
  statuses: { firm_id: string; status: string; reserved_until: string | null }[],
  from: { firmId: string; position: number },
  nowMs: number,
): string | null {
  const busy = new Set(
    statuses
      .filter(
        (s) =>
          s.status !== "new" ||
          (s.reserved_until !== null && new Date(s.reserved_until).getTime() > nowMs),
      )
      .map((s) => s.firm_id),
  );
  const free = members.filter((m) => m.firm_id !== from.firmId && !busy.has(m.firm_id));
  const next = free.find((m) => m.position > from.position) ?? free[0];
  return next ? next.firm_id : null;
}

type Place<Group> = { group_id: string; position: number; firm_group: Group | Group[] };

/** The list a firm is shown in: a real list before an example one, and the newest of those. */
export function latestPlace<Group extends { is_demo: boolean; created_at: string }>(
  places: Place<Group>[],
): (Place<Group> & { group: Group }) | undefined {
  return places
    .map((p) => ({ ...p, group: Array.isArray(p.firm_group) ? p.firm_group[0] : p.firm_group }))
    .filter((p) => p.group)
    .sort(
      (a, b) =>
        Number(a.group.is_demo) - Number(b.group.is_demo) ||
        b.group.created_at.localeCompare(a.group.created_at),
    )[0];
}
