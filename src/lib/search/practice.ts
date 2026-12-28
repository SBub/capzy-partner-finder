/**
 * One practice can be several companies: the same office and at least one shared active officer or owner.
 * Contact details (website, map listing, phone) belong to the practice, not to one legal entity.
 * The rule itself is the pick code's (`groupPractices` and `peopleKeys`), used here with the address and
 * people only: a "possible duplicate" link never makes two firms one practice here.
 * An address whose building could not be read ("postcode|") is not counted as the same office.
 */
import { db, must } from "@/lib/db";
import { FACT, type FactRow } from "@/lib/facts";
import { chunks } from "@/lib/pick/data";
import { groupPractices, peopleKeys } from "@/lib/pick/practice";
import { currentFacts } from "./store";

const realOffice = (addressKey: string) =>
  !addressKey.endsWith("|") && !addressKey.startsWith("area:");

/** For each of these firms: the ids of its practice among them, itself included. Only Companies House firms can be siblings. */
export async function practicesAmong(firmIds: string[]): Promise<Map<string, string[]>> {
  const ids = [...new Set(firmIds)];
  const addresses = new Map<string, string[]>();
  for (const part of chunks(ids, 100)) {
    const offices = must(
      await db()
        .from("firm_office")
        .select("firm_id, address_key")
        .in("firm_id", part)
        .eq("source", "companies_house"),
    ) as { firm_id: string; address_key: string }[];
    for (const o of offices)
      if (realOffice(o.address_key))
        addresses.set(o.firm_id, [...(addresses.get(o.firm_id) ?? []), o.address_key]);
  }
  const facts = new Map<string, Map<string, FactRow>>();
  for (const f of await currentFacts([...addresses.keys()], [FACT.chOfficers, FACT.chOwners])) {
    facts.set(f.firm_id, (facts.get(f.firm_id) ?? new Map<string, FactRow>()).set(f.key, f));
  }
  return groupPractices(
    ids.map((id) => ({
      id,
      addressKeys: addresses.get(id) ?? [],
      people: peopleKeys(facts.get(id) ?? new Map()),
      sameAs: [],
    })),
  );
}

/** The other companies of this firm's practice that we have saved. */
export async function siblingsOf(firmId: string): Promise<string[]> {
  const own = must(
    await db()
      .from("firm_office")
      .select("address_key")
      .eq("firm_id", firmId)
      .eq("source", "companies_house"),
  ) as { address_key: string }[];
  const keys = own.map((o) => o.address_key).filter(realOffice);
  if (!keys.length) return [];
  const there = must(
    await db()
      .from("firm_office")
      .select("firm_id")
      .in("address_key", keys)
      .eq("source", "companies_house")
      .limit(500),
  ) as { firm_id: string }[];
  const practice =
    (await practicesAmong([firmId, ...there.map((o) => o.firm_id)])).get(firmId) ?? [];
  return practice.filter((id) => id !== firmId);
}

/**
 * The Google place of the firm's practice: its own place ID or, failing that, the one held by another
 * company of the same practice. For loading the live phone on the firm page. Null when there is none.
 */
export async function practicePlaceId(firmId: string): Promise<string | null> {
  const own = (
    must(await db().from("firm").select("google_place_id").eq("id", firmId)) as {
      google_place_id: string | null;
    }[]
  )[0];
  if (!own) return null;
  if (own.google_place_id) return own.google_place_id;
  const siblings = await siblingsOf(firmId);
  if (!siblings.length) return null;
  const rows = must(
    await db()
      .from("firm")
      .select("id, google_place_id")
      .in("id", siblings)
      .not("google_place_id", "is", null)
      .order("id"),
  ) as { google_place_id: string }[];
  return rows[0]?.google_place_id ?? null;
}
