/**
 * The few numbers and the first opening lines shown above the Firms list of one city.
 * Read only, from our own database, in two rounds: four small requests side by side, then one for
 * the opening lines of the firms on the list. Nothing here waits for the list itself.
 */
import { db, must } from "@/lib/db";
import { FACT, type FactRow } from "@/lib/facts";
import { openingLine } from "@/lib/playbook/sheet";
import { poolCount } from "@/lib/search/store";

/** How many firms the "Start with these" strip shows at most. */
export const START_WITH = 5;

export type StartWithFirm = {
  firmId: string;
  /** The firm's place on the list. */
  position: number;
  name: string;
  line: string;
  /** The exact words on the firm's website the line was written from. */
  quote: string;
};

export type FirmsHeader = {
  /** Firms on the current list of the city. */
  onList: number;
  /** Every firm saved for the city by the search. */
  found: number;
  /** Firms of the city with at least one saved page of their own website. */
  websitesRead: number;
  /** Firms of the city with a phone number found, on their own website or on their map listing. */
  withNumber: number;
  /** The first firms of the list, in list order, that have an opening line. */
  startWith: StartWithFirm[];
};

type Counted = PromiseLike<{ count: number | null; error: { message: string } | null }>;

async function counted(query: Counted): Promise<number> {
  const { count, error } = await query;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** Firms saved for the city that have at least one saved page. Each firm counts once. */
function websitesRead(cityKey: string): Promise<number> {
  return counted(
    db()
      .from("pool_member")
      .select("firm_id, firm!inner(page_snapshot!inner(id))", { count: "exact", head: true })
      .eq("city_key", cityKey),
  );
}

/**
 * Firms saved for the city with a phone number found: printed on their own website, or on their map
 * listing when it was asked. Each firm counts once. A map listing is only asked as far down the
 * order as a list needs, so this is "found so far", never "every firm that has a number".
 */
function withNumber(cityKey: string): Promise<number> {
  return counted(
    db()
      .from("pool_member")
      .select("firm_id, firm!inner(fact!inner(key))", { count: "exact", head: true })
      .eq("city_key", cityKey)
      .in("firm.fact.key", [FACT.webPhone, FACT.callable])
      .eq("firm.fact.status", "found")
      .is("firm.fact.superseded_at", null)
      .is("firm.fact.removed_at", null),
  );
}

type MemberRow = {
  firm_id: string;
  position: number;
  firm: { name: string } | { name: string }[];
  firm_group: { seq: number } | { seq: number }[];
};
const one = <T>(value: T | T[]): T | undefined => (Array.isArray(value) ? value[0] : value);

/** The firms on the newest list of the city, in list order. Example lists are never counted. */
async function listMembers(
  cityKey: string,
): Promise<{ firmId: string; position: number; name: string }[]> {
  const rows = must(
    await db()
      .from("group_member")
      .select("firm_id, position, firm!inner(name), firm_group!inner(city_key, is_demo, seq)")
      .eq("firm_group.city_key", cityKey)
      .eq("firm_group.is_demo", false)
      .order("position")
      .limit(1000),
  ) as unknown as MemberRow[];
  const seqOf = (row: MemberRow) => one(row.firm_group)?.seq ?? 0;
  const newest = Math.max(0, ...rows.map(seqOf));
  return rows
    .filter((row) => seqOf(row) === newest)
    .map((row) => ({
      firmId: row.firm_id,
      position: row.position,
      name: one(row.firm)?.name ?? "",
    }));
}

/**
 * Everything the header of the Firms list shows for a city. Null when the city has no list yet.
 * An opening line is read with the same rule as on the firm page: a line with no quote, or one that
 * was removed, is not a line.
 */
export async function getFirmsHeader(cityKey: string): Promise<FirmsHeader | null> {
  const [members, found, read, numbers] = await Promise.all([
    listMembers(cityKey),
    poolCount(cityKey),
    websitesRead(cityKey),
    withNumber(cityKey),
  ]);
  if (members.length === 0) return null;

  const facts = must(
    await db()
      .from("fact")
      .select("*")
      .eq("key", FACT.webOpeningLine)
      .is("superseded_at", null)
      .is("removed_at", null)
      .in(
        "firm_id",
        members.map((member) => member.firmId),
      ),
  ) as FactRow[];
  const lineOf = new Map(
    facts.map((fact) => [fact.firm_id, openingLine(new Map([[fact.key, fact]]))]),
  );

  const startWith: StartWithFirm[] = [];
  for (const member of members) {
    const opening = lineOf.get(member.firmId);
    if (!opening) continue;
    startWith.push({ ...member, line: opening.line, quote: opening.quote });
    if (startWith.length === START_WITH) break;
  }
  return {
    onList: members.length,
    found,
    websitesRead: read,
    withNumber: numbers,
    startWith,
  };
}
