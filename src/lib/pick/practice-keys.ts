/**
 * Writes down which practice every firm belongs to (`firm.practice_key`), so that the database
 * can apply "one practice, one call" when a call is started.
 *
 * The rule is the one in practice.ts and nowhere else: same office address AND a shared person,
 * or a link a person confirmed as "same". A "possible duplicate" does not join practices here:
 * call state is only shared between firms we are sure about.
 *
 * The key of a practice is the smallest firm id in it; a firm alone needs no key.
 * Keys are only ever written here. Call state is never moved: the database reads the state of
 * all firms with the same key at the moment a call is started. So after a merge the stricter
 * state of the two holds for both, and after a split each firm answers for its own history again.
 */
import { db, must } from "../db";
import { FACT, type FactRow } from "../facts";
import { allRows, chunks } from "./data";
import { groupPractices, peopleKeys, type PracticeInput } from "./practice";

/** Every firm of a practice with sisters carries the key (the smallest id); a firm alone carries none. */
export function practiceKeys(
  firmIds: string[],
  practices: Map<string, string[]>,
): { firm_id: string; key: string | null }[] {
  return firmIds.map((id) => {
    const ids = practices.get(id) ?? [id];
    return { firm_id: id, key: ids.length > 1 ? ids[0] : null };
  });
}

/**
 * Works the keys out again and saves the ones that changed. Safe to call any number of times.
 * It always covers every saved firm, not only one city: a practice does not stop at a city line,
 * and a key worked out from half of a practice would be wrong.
 */
export async function refreshPracticeKeys(): Promise<{
  firms: number;
  practicesWithSisters: number;
  changed: number;
}> {
  const firms = await allRows<{ id: string }>((from, to) =>
    db().from("firm").select("id").order("id").range(from, to),
  );
  const items = new Map<string, PracticeInput & { facts: Map<string, FactRow> }>(
    firms.map((f) => [
      f.id,
      { id: f.id, addressKeys: [], people: [], sameAs: [], facts: new Map() },
    ]),
  );

  const offices = await allRows<{ id: string; firm_id: string; address_key: string }>((from, to) =>
    db().from("firm_office").select("id, firm_id, address_key").order("id").range(from, to),
  );
  for (const o of offices) items.get(o.firm_id)?.addressKeys.push(o.address_key);

  const links = await allRows<{ id: string; firm_a: string; firm_b: string }>((from, to) =>
    db()
      .from("firm_link")
      .select("id, firm_a, firm_b")
      .eq("state", "same")
      .order("id")
      .range(from, to),
  );
  for (const l of links) {
    items.get(l.firm_a)?.sameAs.push(l.firm_b);
    items.get(l.firm_b)?.sameAs.push(l.firm_a);
  }

  const people = await allRows<FactRow>((from, to) =>
    db()
      .from("fact")
      .select("*")
      .in("key", [FACT.chOfficers, FACT.chOwners])
      .eq("status", "found")
      .is("superseded_at", null)
      .is("removed_at", null)
      .order("id")
      .range(from, to),
  );
  for (const f of people) items.get(f.firm_id)?.facts.set(f.key, f);
  for (const item of items.values()) item.people = peopleKeys(item.facts);

  const keys = practiceKeys(
    firms.map((f) => f.id),
    groupPractices([...items.values()]),
  );
  let changed = 0;
  for (const part of chunks(keys))
    changed += must(await db().rpc("set_practice_keys", { p_keys: part })) as number;
  const withSisters = new Set(keys.map((k) => k.key).filter((k) => k !== null)).size;
  return { firms: firms.length, practicesWithSisters: withSisters, changed };
}
