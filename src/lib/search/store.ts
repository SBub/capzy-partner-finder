/** Everything the search reads from and writes to the database. It never touches statuses, calls or "do not contact". */
import { db, must } from "@/lib/db";
import { FACT, type FactKey, type FactRow } from "@/lib/facts";
import { chunks } from "@/lib/pick/data";
import { companyUrl, type ChCompany } from "@/lib/sources/companies-house";
import { addressKey, normalisePostcode } from "./address";

export type RunRef = { id: string; city_key: string; city_label: string };

export type FactInput = {
  firm_id: string;
  key: FactKey | typeof WEB_COMPANY_NUMBER | "web.company_name_match";
  status: "found" | "not_found";
  value: unknown;
  is_estimate?: boolean;
  source: "companies_house" | "google_places" | "derived" | "website";
  source_url: string | null;
  /** Only for the company number found on the firm's website. */
  quote?: string;
  page_snapshot_id?: string;
  fetched_at: string;
};

/** Where on the firm's own website its company number is printed: value is the number, with quote and page. */
export const WEB_COMPANY_NUMBER = "web.company_number";

export type PoolFirm = {
  id: string;
  name: string;
  company_number: string | null;
  google_place_id: string | null;
  website_domain: string | null;
  /** Registered office from Companies House, when there is one. */
  postcode: string | null;
  address_key: string | null;
};

/** Shown where a name would be, for a firm known only from Google: the name may not be saved, load it with freshPlace(). */
export const PLACES_ONLY_NAME = "Google Maps listing";

export async function saveFacts(facts: FactInput[]): Promise<void> {
  for (const part of chunks(facts, 300)) must(await db().rpc("save_facts", { p_facts: part }));
}

export async function addToPool(run: RunRef, firmIds: string[]): Promise<void> {
  for (const ids of chunks([...new Set(firmIds)], 100)) {
    must(
      await db()
        .from("pool_member")
        .upsert(
          ids.map((firm_id) => ({
            city_key: run.city_key,
            firm_id,
            first_seen_run: run.id,
            last_seen_run: run.id,
          })),
          {
            onConflict: "city_key,firm_id",
            ignoreDuplicates: true,
          },
        ),
    );
    must(
      await db()
        .from("pool_member")
        .update({ last_seen_run: run.id })
        .eq("city_key", run.city_key)
        .in("firm_id", ids),
    );
  }
}

export const legalForm = (type: string) =>
  type === "ltd" ? "ltd" : type === "llp" ? "llp" : "other";

/** Saves one page of Companies House firms: the firm, its registered office, pool membership and basic facts. */
export async function saveCompanies(
  run: RunRef,
  companies: ChCompany[],
  fetchedAt: string,
): Promise<void> {
  const unique = [...new Map(companies.map((c) => [c.company_number, c])).values()];
  for (const part of chunks(unique, 100)) {
    const saved = must(
      await db()
        .from("firm")
        .upsert(
          part.map((c) => ({
            name: c.company_name,
            company_number: c.company_number,
            legal_form: legalForm(c.company_type),
          })),
          {
            onConflict: "company_number",
          },
        )
        .select("id, company_number"),
    ) as { id: string; company_number: string }[];
    const idOf = new Map(saved.map((f) => [f.company_number, f.id]));
    const ids = saved.map((f) => f.id);

    // The registered office can move, so the Companies House office is replaced, not added to.
    must(
      await db().from("firm_office").delete().in("firm_id", ids).eq("source", "companies_house"),
    );
    const offices = part.flatMap((c) => {
      const postcode = normalisePostcode(c.registered_office_address?.postal_code);
      const firm_id = idOf.get(c.company_number);
      if (!postcode || !firm_id) return [];
      // "postcode|" = the building could not be read, so no companies will be counted at it.
      return [
        {
          firm_id,
          postcode,
          address_key: addressKey(c.registered_office_address) ?? `${postcode}|`,
          source: "companies_house",
        },
      ];
    });
    if (offices.length)
      must(await db().from("firm_office").upsert(offices, { onConflict: "firm_id,address_key" }));

    await addToPool(run, ids);

    await saveFacts(
      part.flatMap((c) => {
        const firm_id = idOf.get(c.company_number);
        if (!firm_id) return [];
        const base = {
          firm_id,
          source: "companies_house" as const,
          source_url: companyUrl(c.company_number),
          fetched_at: fetchedAt,
        };
        return [
          {
            ...base,
            key: FACT.chStatus,
            status: "found" as const,
            value: { status: c.company_status, type: c.company_type },
          },
          {
            ...base,
            key: FACT.chSicCodes,
            status: "found" as const,
            value: [...(c.sic_codes ?? [])].sort(),
          },
          c.date_of_creation
            ? {
                ...base,
                key: FACT.chIncorporatedOn,
                status: "found" as const,
                value: c.date_of_creation,
              }
            : { ...base, key: FACT.chIncorporatedOn, status: "not_found" as const, value: null },
        ];
      }),
    );
  }
}

/** Firms this search found in the city, in a stable order. Pages through the 1000-row limit. */
export async function poolFirms(run: RunRef): Promise<PoolFirm[]> {
  const ids: string[] = [];
  for (let from = 0; ; from += 1000) {
    const rows = must(
      await db()
        .from("pool_member")
        .select("firm_id")
        .eq("city_key", run.city_key)
        .eq("last_seen_run", run.id)
        .order("firm_id")
        .range(from, from + 999),
    ) as { firm_id: string }[];
    ids.push(...rows.map((r) => r.firm_id));
    if (rows.length < 1000) break;
  }
  const out: PoolFirm[] = [];
  for (const part of chunks(ids, 100)) {
    const firms = must(
      await db()
        .from("firm")
        .select("id, name, company_number, google_place_id, website_domain")
        .in("id", part),
    ) as Omit<PoolFirm, "postcode" | "address_key">[];
    const offices = must(
      await db()
        .from("firm_office")
        .select("firm_id, postcode, address_key")
        .in("firm_id", part)
        .eq("source", "companies_house"),
    ) as { firm_id: string; postcode: string; address_key: string }[];
    const officeOf = new Map(offices.map((o) => [o.firm_id, o]));
    const firmOf = new Map(firms.map((f) => [f.id, f]));
    for (const id of part) {
      const f = firmOf.get(id);
      if (f)
        out.push({
          ...f,
          postcode: officeOf.get(id)?.postcode ?? null,
          address_key: officeOf.get(id)?.address_key ?? null,
        });
    }
  }
  return out;
}

export async function currentFacts(
  firmIds: string[],
  keys: (FactKey | typeof WEB_COMPANY_NUMBER)[],
): Promise<FactRow[]> {
  const out: FactRow[] = [];
  for (const part of chunks(firmIds, 100)) {
    out.push(
      ...(must(
        await db()
          .from("fact")
          .select("*")
          .in("firm_id", part)
          .in("key", keys)
          .is("superseded_at", null)
          .is("removed_at", null),
      ) as FactRow[]),
    );
  }
  return out;
}

/** Names of active directors, partners and owners, per company number, for the firms we have saved. */
export async function peopleByCompanyNumber(numbers: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const firms: { id: string; company_number: string }[] = [];
  for (const part of chunks([...new Set(numbers)], 100)) {
    firms.push(
      ...(must(
        await db().from("firm").select("id, company_number").in("company_number", part),
      ) as typeof firms),
    );
  }
  const numberOf = new Map(firms.map((f) => [f.id, f.company_number]));
  for (const fact of await currentFacts(
    firms.map((f) => f.id),
    [FACT.chOfficers, FACT.chOwners],
  )) {
    const number = numberOf.get(fact.firm_id);
    if (!number || fact.status !== "found" || !Array.isArray(fact.value)) continue;
    const names = (fact.value as { name?: string }[])
      .map((p) => p.name)
      .filter((n): n is string => !!n);
    out.set(number, [...(out.get(number) ?? []), ...names]);
  }
  return out;
}

/** Firm ids ordered by estimated clients in Capzy's sectors, largest first. Firms without an estimate are left out. */
export async function topByClientsInSectors(firmIds: string[]): Promise<string[]> {
  const facts = await currentFacts(firmIds, [FACT.estClientsInSectors]);
  return facts
    .filter((f) => f.status === "found")
    .map((f) => ({
      id: f.firm_id,
      total: Number((f.value as { total?: number } | null)?.total ?? 0),
    }))
    .sort((a, b) => b.total - a.total || a.id.localeCompare(b.id))
    .map((f) => f.id);
}

export async function poolCount(cityKey: string): Promise<number> {
  const { count, error } = await db()
    .from("pool_member")
    .select("firm_id", { count: "exact", head: true })
    .eq("city_key", cityKey);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** Of these firms, the ones whose current fact `key` was fetched after `sinceIso`. */
export async function firmsWithFreshFact(
  firmIds: string[],
  key: FactKey,
  sinceIso: string,
): Promise<Set<string>> {
  return new Set(
    (await currentFacts(firmIds, [key]))
      .filter((f) => Date.parse(f.fetched_at) >= Date.parse(sinceIso))
      .map((f) => f.firm_id),
  );
}

async function firmIdsFrom(
  fn: string,
  firmIds: string[],
  extra: Record<string, unknown> = {},
): Promise<Set<string>> {
  const out = new Set<string>();
  for (const part of chunks(firmIds, 200)) {
    for (const id of (must(await db().rpc(fn, { p_firm_ids: part, ...extra })) as
      string[] | null) ?? [])
      out.add(id);
  }
  return out;
}
/** Of these firms, the ones with saved website pages. */
export const firmsWithPages = (firmIds: string[]) => firmIdsFrom("firms_with_pages", firmIds);
/** Of these firms, the ones whose website was read (answers saved) since `sinceIso`. */
export const firmsReadSince = (firmIds: string[], sinceIso: string) =>
  firmIdsFrom("firms_read_since", firmIds, { p_since: sinceIso });
