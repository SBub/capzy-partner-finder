/**
 * The old way of reading a city's pool: portions of 100 firms, table by table, one request after
 * another. The app never imports it. It exists only as the reference that the one-request reader
 * (`loadCandidates`, database function `list_pool`) is compared with, in
 * tests/firms-page-speed.db.test.ts and in scripts/time-firms-page.ts.
 */
import type { FactRow } from "@/lib/facts";
import { db } from "@/lib/db";
import { listFlags } from "@/lib/pick";
import { allRows, chunks, loadCurrentFacts, loadFirms } from "@/lib/pick/data";
import type { Candidate } from "@/lib/pick/rules";

type PartnerRow = { company_number: string | null; website_domain: string | null };
type BlockedRow = PartnerRow & { google_place_id: string | null };

/** A candidate with its facts as saved: every key and every column. */
export type FullCandidate = Omit<Candidate, "facts"> & { facts: Map<string, FactRow> };

export async function loadCandidatesByManyRequests(cityKey: string): Promise<FullCandidate[]> {
  const pool = await allRows<{ firm_id: string }>((from, to) =>
    db()
      .from("pool_member")
      .select("firm_id")
      .eq("city_key", cityKey)
      .order("firm_id")
      .range(from, to),
  );
  const firmIds = pool.map((p) => p.firm_id);
  if (firmIds.length === 0) return [];

  const firms = await loadFirms(firmIds);
  const facts = await loadCurrentFacts(firmIds);

  const status = new Map<string, string>();
  const grouped = new Set<string>();
  for (const ids of chunks(firmIds)) {
    const statuses = await allRows<{ firm_id: string; status: string }>((from, to) =>
      db()
        .from("firm_status")
        .select("firm_id, status")
        .in("firm_id", ids)
        .order("firm_id")
        .range(from, to),
    );
    for (const s of statuses) status.set(s.firm_id, s.status);
    const members = await allRows<{ firm_id: string }>((from, to) =>
      db()
        .from("group_member")
        .select("firm_id, firm_group!inner(is_demo)")
        .in("firm_id", ids)
        .eq("firm_group.is_demo", false)
        .order("firm_id")
        .range(from, to),
    );
    for (const m of members) grouped.add(m.firm_id);
  }

  // Office addresses and "same firm" decisions, so that one practice takes one place.
  const addresses = new Map<string, string[]>();
  const sameAs = new Map<string, string[]>();
  const possible = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, value: string) =>
    map.set(key, [...(map.get(key) ?? []), value]);
  for (const ids of chunks(firmIds)) {
    const offices = await allRows<{ id: string; firm_id: string; address_key: string }>(
      (from, to) =>
        db()
          .from("firm_office")
          .select("id, firm_id, address_key")
          .in("firm_id", ids)
          .order("id")
          .range(from, to),
    );
    for (const o of offices) add(addresses, o.firm_id, o.address_key);
    for (const column of ["firm_a", "firm_b"] as const) {
      // 'different' is a person's decision that two firms are not one: those links are not loaded.
      const links = await allRows<{ id: string; firm_a: string; firm_b: string; state: string }>(
        (from, to) =>
          db()
            .from("firm_link")
            .select("id, firm_a, firm_b, state")
            .in("state", ["same", "possible"])
            .in(column, ids)
            .order("id")
            .range(from, to),
      );
      for (const l of links)
        add(
          l.state === "same" ? sameAs : possible,
          l[column],
          column === "firm_a" ? l.firm_b : l.firm_a,
        );
    }
  }

  const partners = await allRows<PartnerRow>((from, to) =>
    db()
      .from("existing_partner")
      .select("company_number, website_domain")
      .order("id")
      .range(from, to),
  );
  const blocked = await allRows<BlockedRow>((from, to) =>
    db()
      .from("do_not_contact")
      .select("company_number, google_place_id, website_domain")
      .order("id")
      .range(from, to),
  );
  const flags = listFlags(partners, blocked);

  return firms.map((firm) => ({
    firm,
    facts: facts.get(firm.id) ?? new Map(),
    status: status.get(firm.id) ?? "new",
    inEarlierGroup: grouped.has(firm.id),
    addressKeys: addresses.get(firm.id) ?? [],
    sameAs: sameAs.get(firm.id) ?? [],
    possibleSameAs: possible.get(firm.id) ?? [],
    ...flags(firm),
  }));
}
