import type { CurrentGroup, GroupView, PickGroup } from "../contracts";
import { db, must } from "../db";
import { ensureSeed } from "../playbook";
import { allRows, chunks, loadCurrentFacts, loadFirms, type FirmRow } from "./data";
import { numberNeededFrom, saveCallable, selectCallableGroup, type PhoneLookup } from "./phone";
import { refreshPracticeKeys } from "./practice-keys";
import {
  parseListRules,
  type Candidate,
  type ListRules,
  type NumberNeeded,
  type Slot,
} from "./rules";

export { failedCheck, parseListRules, tallyChecks } from "./rules";
export { refreshPracticeKeys } from "./practice-keys";
export { selectCallableGroup, type PhoneLookup } from "./phone";

type GroupRow = {
  id: string;
  city_key: string;
  seq: number;
  rules_version: number;
  note: string | null;
};

async function findGroup(cityKey: string, seq: number): Promise<GroupRow | null> {
  return must(
    await db()
      .from("firm_group")
      .select("id, city_key, seq, rules_version, note")
      .eq("city_key", cityKey)
      .eq("seq", seq)
      .eq("is_demo", false)
      .maybeSingle(),
  ) as GroupRow | null;
}

/** The list rules in force: the highest approved version. */
export async function currentListRules(): Promise<{ version: number; rules: ListRules }> {
  await ensureSeed();
  const row = must(
    await db()
      .from("list_rules_version")
      .select("version, settings")
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ) as { version: number; settings: unknown } | null;
  if (!row) throw new Error("no list rules are saved");
  return { version: row.version, rules: parseListRules(row.settings) };
}

type PartnerRow = { company_number: string | null; website_domain: string | null };
type BlockedRow = {
  company_number: string | null;
  google_place_id: string | null;
  website_domain: string | null;
};

/**
 * Is a firm one of Capzy's partners already, and is it on the "do not contact" list?
 * A partner is known by its company number or its website; a blocked firm by its company number,
 * its map listing or its website.
 */
export function listFlags(partners: PartnerRow[], blocked: BlockedRow[]) {
  const partnerNumbers = new Set(
    partners.map((p) => p.company_number).filter((v): v is string => !!v),
  );
  const partnerDomains = new Set(
    partners.map((p) => p.website_domain?.toLowerCase()).filter((v): v is string => !!v),
  );
  const blockedNumbers = new Set(
    blocked.map((b) => b.company_number).filter((v): v is string => !!v),
  );
  const blockedPlaces = new Set(
    blocked.map((b) => b.google_place_id).filter((v): v is string => !!v),
  );
  const blockedDomains = new Set(
    blocked.map((b) => b.website_domain).filter((v): v is string => !!v),
  );
  return (
    firm: Pick<FirmRow, "company_number" | "google_place_id" | "website_domain">,
  ): { isExistingPartner: boolean; isDoNotContact: boolean } => ({
    isExistingPartner:
      (firm.company_number !== null && partnerNumbers.has(firm.company_number)) ||
      (firm.website_domain !== null && partnerDomains.has(firm.website_domain.toLowerCase())),
    isDoNotContact:
      (firm.company_number !== null && blockedNumbers.has(firm.company_number)) ||
      (firm.google_place_id !== null && blockedPlaces.has(firm.google_place_id)) ||
      (firm.website_domain !== null && blockedDomains.has(firm.website_domain)),
  });
}

/** Everything the rules need about the firms of one city's pool, read from saved rows only. */
export async function loadCandidates(cityKey: string): Promise<Candidate[]> {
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

/**
 * Creates group number `expectedSeq` for the city, or returns the one that already exists.
 * The rules decide who is in it and in which order. Pressing twice gives one group.
 * Throws with a plain message when there is nothing to pick from.
 */
export const pickGroup: PickGroup = (cityKey, expectedSeq, actor) =>
  pickGroupWith(cityKey, expectedSeq, actor);

/**
 * Firms that passed every other check but have no phone number, in the order of the list.
 * Read from the facts saved now: a firm leaves this list by itself once a number is found.
 */
export async function numberNeeded(cityKey: string, limit: number): Promise<NumberNeeded[]> {
  const { rules } = await currentListRules();
  return numberNeededFrom(await loadCandidates(cityKey), rules, limit);
}

/** Same as `pickGroup`, with the live phone lookup replaceable. Tests use this. */
export async function pickGroupWith(
  cityKey: string,
  expectedSeq: number,
  actor: string,
  deps: { phoneLookup?: PhoneLookup } = {},
): Promise<{ groupId: string; created: boolean }> {
  const existing = await findGroup(cityKey, expectedSeq);
  if (existing) return { groupId: existing.id, created: false };

  // The database applies "one practice, one call" through these keys: bring them up to date before a list is made.
  await refreshPracticeKeys();
  const { version, rules } = await currentListRules();
  const candidates = await loadCandidates(cityKey);
  if (candidates.length === 0)
    throw new Error("No firms are saved for this city yet. Run a search first.");
  const selection = await selectCallableGroup(candidates, rules, deps.phoneLookup);
  // What we learned about phone numbers is kept even when no group comes out of it.
  await saveCallable(selection.asked);
  if (selection.members.length === 0) {
    throw new Error(
      `None of the ${candidates.length} firms saved for this city passed the checks, or all were already contacted. No group was created.`,
    );
  }

  const { data, error } = await db().rpc("create_group", {
    p_city_key: cityKey,
    p_seq: expectedSeq,
    p_rules_version: version,
    p_actor: actor,
    p_note: selection.note,
    p_members: selection.members,
  });
  if (error) {
    // Someone else created the same group a moment ago: return theirs.
    if (error.code === "23505") {
      const theirs = await findGroup(cityKey, expectedSeq);
      if (theirs) return { groupId: theirs.id, created: false };
    }
    throw new Error(error.message);
  }
  return { groupId: data as string, created: true };
}

async function groupView(group: GroupRow): Promise<GroupView> {
  const members = must(
    await db()
      .from("group_member")
      .select("firm_id, position, slot, reason")
      .eq("group_id", group.id)
      .order("position"),
  ) as { firm_id: string; position: number; slot: Slot; reason: string }[];
  return {
    groupId: group.id,
    cityKey: group.city_key,
    seq: group.seq,
    rulesVersion: group.rules_version,
    note: group.note,
    members: members.map((m) => ({
      firmId: m.firm_id,
      position: m.position,
      slot: m.slot,
      reason: m.reason,
    })),
  };
}

/** The latest real (non-demo) group of a city, with its members in list order. */
export const currentGroup: CurrentGroup = async (cityKey) => {
  const group = must(
    await db()
      .from("firm_group")
      .select("id, city_key, seq, rules_version, note")
      .eq("city_key", cityKey)
      .eq("is_demo", false)
      .order("seq", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ) as GroupRow | null;
  return group ? groupView(group) : null;
};
