/**
 * "A firm is in the 20 only if we found a phone number for it."
 * A number on the firm's own website is a saved fact. A number on its map listing is asked for live,
 * when a list is made, and is NEVER saved: we keep only our own decision (callable or not, and when asked).
 * Nothing here can phone anyone.
 */
import { db } from "../db";
import { practicePlaceId } from "../search/practice";
import { freshPlace, googlePlacesKey } from "../sources/google-places";
import {
  numberNeededAmong,
  phoneUnknown,
  selectGroup,
  type Candidate,
  type ListRules,
  type NumberNeeded,
  type Selection,
} from "./rules";

/** Our own decision about a firm, saved as a fact. The value holds no phone number. */
export const CALLABLE_KEY = "derived.callable";

export type PhoneAnswer = {
  via: "map_listing" | "none" | "not_checked";
  /** The map listing that was asked, if the practice has one. */
  placeId: string | null;
  /** True when a paid request was made. */
  requested: boolean;
};
export type PhoneLookup = (firmId: string) => Promise<PhoneAnswer>;

/** Asks the map listing of the firm's practice, now. A missing key or any error is "not checked", never "none". */
export const livePhoneLookup: PhoneLookup = async (firmId) => {
  let placeId: string | null = null;
  try {
    placeId = await practicePlaceId(firmId);
    if (!placeId) return { via: "none", placeId: null, requested: false };
    if (!googlePlacesKey()) return { via: "not_checked", placeId, requested: false };
    const place = await freshPlace(placeId);
    // The number is looked at and dropped here; only "has one" leaves this function.
    return { via: place?.phone?.trim() ? "map_listing" : "none", placeId, requested: true };
  } catch {
    return { via: "not_checked", placeId, requested: placeId !== null };
  }
};

export type CallableSelection = Selection & {
  /** Every firm whose map listing was asked this time, with the answer. */
  asked: Map<string, PhoneAnswer>;
  /** How many paid requests were made. */
  requests: number;
  /** Firms left out only because their listing could not be asked. */
  notChecked: number;
  /** The candidates with the answers filled in, for the tally and the number-needed list. */
  candidates: Candidate[];
};

/**
 * Picks the list, asking map listings only as far down the order as needed to fill it:
 * pick as if every unknown firm had a number, ask the unknown ones that got a place, and repeat
 * until every member of the list is known to have a number.
 */
export async function selectCallableGroup(
  candidates: Candidate[],
  rules: ListRules,
  lookup: PhoneLookup = livePhoneLookup,
): Promise<CallableSelection> {
  const asked = new Map<string, PhoneAnswer>();
  let current = candidates;
  for (;;) {
    const selection = selectGroup(current, rules);
    const unknown = phoneUnknown(current, rules);
    const toAsk = selection.members.map((m) => m.firm_id).filter((id) => unknown.has(id));
    if (toAsk.length === 0) {
      const notChecked = [...asked.values()].filter((a) => a.via === "not_checked").length;
      const note =
        notChecked > 0
          ? [
              selection.note,
              `${notChecked} ${notChecked === 1 ? "firm was" : "firms were"} left out because the map listing could not be asked for a phone number; pick again later.`,
            ]
              .filter(Boolean)
              .join(" ")
          : selection.note;
      return {
        ...selection,
        note,
        asked,
        requests: [...asked.values()].filter((a) => a.requested).length,
        notChecked,
        candidates: current,
      };
    }
    for (const id of toAsk) asked.set(id, await lookup(id));
    current = current.map((c) =>
      asked.has(c.firm.id) ? { ...c, callable: asked.get(c.firm.id)!.via } : c,
    );
  }
}

const mapsLink = (placeId: string) =>
  `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(placeId)}`;

/** Our decisions as facts (never a number). "Not checked" is not a decision and gives no fact. */
export function callableFacts(asked: Map<string, PhoneAnswer>, at: Date) {
  return [...asked.entries()]
    .filter(([, a]) => a.via !== "not_checked")
    .map(([firmId, a]) => ({
      firm_id: firmId,
      key: CALLABLE_KEY,
      status: a.via === "map_listing" ? "found" : "not_found",
      value: { via: a.via },
      is_estimate: false,
      source: "derived",
      source_url: a.placeId ? mapsLink(a.placeId) : null,
      fetched_at: at.toISOString(),
    }));
}

export async function saveCallable(
  asked: Map<string, PhoneAnswer>,
  at: Date = new Date(),
): Promise<void> {
  const facts = callableFacts(asked, at);
  if (facts.length === 0) return;
  const { error } = await db().rpc("save_facts", { p_facts: facts });
  // Two picks at the same moment asked the same listings: the other one has saved the same decision.
  if (error && error.code !== "23505") throw new Error(error.message);
}

/** Fills in the saved "no number" decisions, so the number-needed list can be read without asking anyone. */
export function withSavedDecisions(candidates: Candidate[]): Candidate[] {
  return candidates.map((c) => {
    const f = c.facts.get(CALLABLE_KEY);
    const via = (f?.value as { via?: unknown } | null | undefined)?.via;
    return via === "none" ? { ...c, callable: "none" as const } : c;
  });
}

export function numberNeededFrom(
  candidates: Candidate[],
  rules: ListRules,
  limit: number,
): NumberNeeded[] {
  return numberNeededAmong(withSavedDecisions(candidates), rules, limit);
}
