import type { CurrentGroup, GroupView, PickGroup } from "../contracts";
import { db, must } from "../db";
import type { RuleFact } from "../facts";
import { ensureSeed } from "../playbook";
import type { FirmRow } from "./data";
import { numberNeededFrom, saveCallable, selectCallableGroup, type PhoneLookup } from "./phone";
import { refreshPracticeKeys } from "./practice-keys";
import {
  LIST_FACT_KEYS,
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

/** What the database function `list_pool` returns. */
type PoolAnswer = {
  firms: (FirmRow & {
    status: string;
    in_earlier_group: boolean;
    facts: Record<string, RuleFact>;
    address_keys: string[];
    same_as: string[];
    possible_same_as: string[];
  })[];
  partners: PartnerRow[];
  blocked: BlockedRow[];
};

/**
 * Everything the rules need about the firms of one city's pool, read from saved rows only.
 * One request, whatever the size of the city: read firm by firm, the waiting alone took up to 24 seconds.
 */
export async function loadCandidates(cityKey: string): Promise<Candidate[]> {
  const pool = must(
    await db().rpc("list_pool", { p_city_key: cityKey, p_fact_keys: LIST_FACT_KEYS }),
  ) as PoolAnswer;
  const flags = listFlags(pool.partners, pool.blocked);
  return pool.firms.map(
    ({ status, in_earlier_group, facts, address_keys, same_as, possible_same_as, ...firm }) => ({
      firm,
      facts: new Map(Object.entries(facts)),
      status,
      inEarlierGroup: in_earlier_group,
      addressKeys: address_keys,
      sameAs: same_as,
      possibleSameAs: possible_same_as,
      ...flags(firm),
    }),
  );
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
  const [{ rules }, candidates] = await Promise.all([currentListRules(), loadCandidates(cityKey)]);
  return numberNeededFrom(candidates, rules, limit);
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
