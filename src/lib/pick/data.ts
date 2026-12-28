import { db } from "../db";
import type { FactRow } from "../facts";

const PAGE = 1000;

type Paged<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

/** Reads every row of a query, 1000 at a time, so a long table is never silently cut short. */
export async function allRows<T>(query: (from: number, to: number) => Paged<T>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

export function chunks<T>(items: T[], size = 100): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The facts we may show or use: the current ones that no check has removed. Keyed by firm, then by fact key. */
export async function loadCurrentFacts(
  firmIds: string[],
): Promise<Map<string, Map<string, FactRow>>> {
  const byFirm = new Map<string, Map<string, FactRow>>();
  for (const ids of chunks(firmIds)) {
    const rows = await allRows<FactRow>((from, to) =>
      db()
        .from("fact")
        .select("*")
        .in("firm_id", ids)
        .is("superseded_at", null)
        .is("removed_at", null)
        .order("id")
        .range(from, to),
    );
    for (const row of rows) {
      if (!byFirm.has(row.firm_id)) byFirm.set(row.firm_id, new Map());
      byFirm.get(row.firm_id)!.set(row.key, row);
    }
  }
  return byFirm;
}

export type FirmRow = {
  id: string;
  name: string;
  company_number: string | null;
  google_place_id: string | null;
  website_domain: string | null;
  legal_form: string | null;
  size_label: "solo" | "small_team" | "larger_firm" | "not_confirmed";
};

export async function loadFirms(firmIds: string[]): Promise<FirmRow[]> {
  const firms: FirmRow[] = [];
  for (const ids of chunks(firmIds)) {
    firms.push(
      ...(await allRows<FirmRow>((from, to) =>
        db()
          .from("firm")
          .select(
            "id, name, company_number, google_place_id, website_domain, legal_form, size_label",
          )
          .in("id", ids)
          .order("id")
          .range(from, to),
      )),
    );
  }
  return firms;
}
