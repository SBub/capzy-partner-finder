const DAY = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Europe/London",
});
const DAY_TIME = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/London",
});

const DAY_TIME_SHORT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/London",
});
/** "28 Dec 14:10" */
export function formatDayTimeShort(iso: string | null | undefined): string {
  if (!iso) return "date unknown";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "date unknown"
    : DAY_TIME_SHORT.format(date).replace(",", "");
}

const TIME = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/London",
});
/** "13:38" */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : TIME.format(date);
}

export function formatDay(iso: string | null | undefined): string {
  if (!iso) return "date unknown";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "date unknown" : DAY.format(date);
}
export function formatDayTime(iso: string | null | undefined): string {
  if (!iso) return "date unknown";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "date unknown" : DAY_TIME.format(date);
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SIZE_LABEL: Record<string, string> = {
  solo: "Solo",
  small_team: "Small team",
  larger_firm: "Larger firm",
  not_confirmed: "Size not confirmed",
};
export const CALL_LABEL: Record<string, string> = {
  not_checked: "Not checked",
  ok_to_call: "OK to call",
  do_not_call: "Do not call",
};
export const STATUS_LABEL: Record<string, string> = {
  new: "New",
  no_answer: "No answer",
  call_back: "Call back",
  joined: "Joined",
  not_interested: "Not interested",
  do_not_contact: "Do not contact",
};
export const RESULT_LABEL = STATUS_LABEL;
