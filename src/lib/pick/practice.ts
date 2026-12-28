/**
 * One practice can be several legal entities: two companies at one address run by the same people.
 * A practice takes one place in a list and gets one call. This file decides, from saved facts only,
 * which firms belong together. It is pure: no database, no network.
 */
import { FACT, type RuleFact } from "../facts";

const TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "prof", "sir", "dame"]);

/** The same key for "SURNAME, First Middle" and "Mr First Middle Surname". Null when the name is too short to trust. */
export function personKey(name: string): string | null {
  const tokens = name
    .toLowerCase()
    .replace(/[^\p{L}\s'-]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length > 0 && !TITLES.has(t));
  return tokens.length >= 2 ? tokens.sort().join(" ") : null;
}

/** The people Companies House shows as active officers or owners of a firm. Companies are not people. */
export function peopleKeys(facts: Map<string, RuleFact>): string[] {
  const keys = new Set<string>();
  for (const [factKey, field] of [
    [FACT.chOfficers, "role"],
    [FACT.chOwners, "kind"],
  ] as const) {
    const fact = facts.get(factKey);
    if (!fact || fact.status !== "found" || !Array.isArray(fact.value)) continue;
    for (const p of fact.value as unknown[]) {
      if (typeof p !== "object" || p === null) continue;
      const o = p as Record<string, unknown>;
      if (typeof o.name !== "string") continue;
      if (
        /corporate|legal|^company$/i.test(typeof o[field] === "string" ? (o[field] as string) : "")
      )
        continue;
      const key = personKey(o.name);
      if (key) keys.add(key);
    }
  }
  return [...keys];
}

export type PracticeInput = {
  id: string;
  /** Normalised office addresses of the firm. */
  addressKeys: string[];
  /** From `peopleKeys`. */
  people: string[];
  /** Firms a person decided are the same firm as this one. */
  sameAs: string[];
};

/**
 * Puts firms into practices. Two firms are one practice when they share an office address AND a person,
 * or when a person marked them as the same. Returns, for every firm id, the sorted ids of its practice
 * (itself included), so the answer does not depend on the order of the input.
 */
export function groupPractices(items: PracticeInput[]): Map<string, string[]> {
  const parent = new Map<string, string>(items.map((i) => [i.id, i.id]));
  const root = (id: string): string => {
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(id, r);
    return r;
  };
  const join = (a: string, b: string) => {
    const [ra, rb] = [root(a), root(b)];
    if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
  };

  const seen = new Map<string, string>(); // "address|person" -> first firm with it
  for (const item of items) {
    for (const address of item.addressKeys) {
      for (const person of item.people) {
        const key = `${address}|${person}`;
        const first = seen.get(key);
        if (first) join(first, item.id);
        else seen.set(key, item.id);
      }
    }
    for (const other of item.sameAs) if (parent.has(other)) join(item.id, other);
  }

  const members = new Map<string, string[]>();
  for (const item of items) {
    const r = root(item.id);
    members.set(r, [...(members.get(r) ?? []), item.id]);
  }
  const result = new Map<string, string[]>();
  for (const ids of members.values()) {
    ids.sort();
    for (const id of ids) result.set(id, ids);
  }
  return result;
}
