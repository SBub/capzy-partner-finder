/**
 * Product analytics: the only events and properties that can ever be sent.
 * They describe how the tool is used. Business results are never counted from them.
 * Never a name, phone number, email, note or website text: only our own ids, labels and numbers.
 *
 * city_key is NOT the city as typed. The search box takes any text, so a name or a phone number typed
 * there by mistake would travel with the event. What is sent is cityHash(): a short, stable code of
 * the normalised city key ("c_" and 14 characters). The same city always gives the same code, so
 * counts per city still work; the words themselves never leave the tool. cleanProps applies it to
 * every city_key, whoever sends the event.
 */
export type AnalyticsEvents = {
  /** city_key: the code from cityHash(), never the typed text (see above). The same holds for every city_key below. */
  city_searched: { city_key: string; already_running: boolean };
  list_shown: { city_key: string; firms_found: number; group_seq: number; is_demo: boolean };
  firm_opened: { firm_id: string; list_position: number | null; is_demo: boolean };
  source_link_opened: { firm_id: string; fact_key: string; source: string };
  script_copied: { firm_id: string; script_version: number };
  first_message_copied: { firm_id: string; edited: boolean };
  doubt_opened: { firm_id: string; doubt_id: string; script_version: number };
  /** A phone number was copied on the firm page. The number itself is never sent. */
  phone_copied: { firm_id: string };
  /** recording is "not_asked" when the call starts: the question is asked during the call. */
  call_started: {
    firm_id: string;
    call_id: string;
    recording: "agreed" | "refused" | "not_asked";
    script_version: number;
    is_simulated: boolean;
  };
  result_saved: {
    firm_id: string;
    call_id: string;
    result: string;
    minutes_after_call: number;
    recording: string;
    is_simulated: boolean;
  };
  notes_missing_shown: { city_key: string; firms: number; is_demo: boolean };
  firm_reported_wrong: { firm_id: string; label: WrongLabel; is_demo: boolean };
  checks_run: { city_key: string; passed: number; failed: number; not_run: number };
  /** A sales lead decided on a script suggestion. "changed" = approved with their own wording. Ids and labels only, never the wording. */
  suggestion_decided: {
    proposal_id: string;
    decision: "approved" | "changed" | "rejected";
    doubt_id: string;
    script_version: number;
    is_simulated: boolean;
  };
  /** Someone opened the evidence of a script suggestion. Ids and labels only, never a quote. */
  suggestion_opened: {
    proposal_id: string;
    doubt_id: string;
    script_version: number;
    is_simulated: boolean;
  };
  /** One step of "Simulate the list" ran. Counts only. */
  list_simulated: { group_id: string; firms: number; is_simulated: boolean };
};
export type AnalyticsEvent = keyof AnalyticsEvents;

export const WRONG_LABELS = ["not_an_accountant", "wrong_person", "closed", "duplicate"] as const;
export type WrongLabel = (typeof WRONG_LABELS)[number];

export const EVENT_NAMES: readonly AnalyticsEvent[] = [
  "city_searched",
  "list_shown",
  "firm_opened",
  "source_link_opened",
  "script_copied",
  "first_message_copied",
  "doubt_opened",
  "call_started",
  "result_saved",
  "notes_missing_shown",
  "firm_reported_wrong",
  "checks_run",
  "phone_copied",
  "suggestion_decided",
  "list_simulated",
  "suggestion_opened",
];

const ALLOWED_PROPS = new Set([
  "city_key",
  "already_running",
  "firms_found",
  "group_seq",
  "is_demo",
  "firm_id",
  "list_position",
  "fact_key",
  "source",
  "script_version",
  "edited",
  "doubt_id",
  "call_id",
  "recording",
  "is_simulated",
  "result",
  "minutes_after_call",
  "firms",
  "label",
  "passed",
  "failed",
  "not_run",
  "proposal_id",
  "decision",
  "group_id",
]);
const LABEL = /^[A-Za-z0-9_.:-]{1,80}$/; // ids and labels only: no spaces, so no sentences or full names
const CITY_HASH = /^c_[0-9a-f]{14}$/;

/**
 * A short stable code for a city key: lower case, spaces trimmed and squeezed, then hashed
 * (cyrb53, 53 bits, plain arithmetic so the browser and the server give the same code).
 * It hides what was typed from a casual reader of the analytics; it is not encryption.
 */
export function cityHash(cityKey: string): string {
  const text = cityKey.toLowerCase().replace(/\s+/g, " ").trim();
  if (CITY_HASH.test(text)) return text;
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const value = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `c_${value.toString(16).padStart(14, "0")}`;
}

/** A second, run-time guard behind the types: anything that is not an allowed id, label or number is dropped. */
export function cleanProps(
  props: Record<string, unknown>,
): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(props)) {
    if (!ALLOWED_PROPS.has(key)) continue;
    if (value === null || typeof value === "boolean") out[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "string" && key === "city_key") {
      // Never the typed text: always the code.
      if (value.trim().length > 0 && value.length <= 200) out[key] = cityHash(value);
    } else if (typeof value === "string" && LABEL.test(value)) out[key] = value;
  }
  return out;
}

export function isAllowedEvent(name: string): name is AnalyticsEvent {
  return (EVENT_NAMES as readonly string[]).includes(name);
}

/**
 * The PostHog key, or null when analytics must stay off: no key is set, or the app runs on a
 * developer's machine (`next dev`). Local use is testing, and it must not mix with real use.
 */
export function analyticsKey(): string | null {
  if (process.env.NODE_ENV === "development") return null;
  return process.env.NEXT_PUBLIC_POSTHOG_KEY || null;
}
