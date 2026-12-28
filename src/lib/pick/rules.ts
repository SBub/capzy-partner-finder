import { FACT, SECTOR_LABEL, SECTORS, type FactKey, type RuleFact, type SectorId } from "../facts";
import { SEARCH_SETTINGS } from "../search/settings";
import type { FirmRow } from "./data";
import { groupPractices, peopleKeys } from "./practice";

/** The saved, versioned list rules (table `list_rules_version`, column `settings`). */
export type ListRules = {
  soloCount: number;
  teamCount: number;
  sectorWeights: Record<SectorId, number>;
  minClientEstimate: number | null;
  groupSize: number;
  /** When true, a firm takes a place only if a phone number was found for its practice. */
  needsPhone: boolean;
  /**
   * True in the first versions: a website that says the firm helps clients raise finance left it out.
   * False from version 3: such a firm is a good partner and stays; only a lender or broker is left out.
   */
  financeOfferLeavesOut: boolean;
  /**
   * False in the first versions: a firm labelled "larger firm" took a team place and was saved there
   * as a "small team", which it is not. True from version 4: it still competes for the team places,
   * in the same order, and its place is saved as "larger firm".
   */
  largerFirmOwnSlot: boolean;
};

export function parseListRules(settings: unknown): ListRules {
  const s = (typeof settings === "object" && settings !== null ? settings : {}) as Record<
    string,
    unknown
  >;
  const int = (v: unknown, name: string): number => {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0)
      throw new Error(`list rules: ${name} must be a whole number`);
    return v;
  };
  const weightsIn = (
    typeof s.sectorWeights === "object" && s.sectorWeights !== null ? s.sectorWeights : {}
  ) as Record<string, unknown>;
  const sectorWeights = Object.fromEntries(
    SECTORS.map((sector) => {
      const w = weightsIn[sector];
      return [sector, typeof w === "number" && Number.isFinite(w) && w >= 0 ? w : 1];
    }),
  ) as Record<SectorId, number>;
  return {
    soloCount: int(s.soloCount, "soloCount"),
    teamCount: int(s.teamCount, "teamCount"),
    groupSize: int(s.groupSize, "groupSize"),
    minClientEstimate: typeof s.minClientEstimate === "number" ? s.minClientEstimate : null,
    sectorWeights,
    needsPhone: s.needsPhone === true,
    financeOfferLeavesOut: s.financeOfferLeavesOut !== false,
    largerFirmOwnSlot: s.largerFirmOwnSlot === true,
  };
}

/**
 * Every fact the rules read, here, in practice.ts and in phone.ts. Only these are loaded for a city:
 * a rule that reads another key must add it to this list, or it will never find it.
 */
export const LIST_FACT_KEYS: readonly FactKey[] = [
  FACT.chStatus,
  FACT.chSicCodes,
  FACT.chIncorporatedOn,
  FACT.chOfficers,
  FACT.chOwners,
  FACT.sharedOffice,
  FACT.estClients,
  FACT.estClientsInSectors,
  FACT.webIsPractice,
  FACT.webSectors,
  FACT.webBody,
  FACT.webFinanceOffer,
  FACT.webNationalChain,
  FACT.webLenderOrBroker,
  FACT.webPhone,
  FACT.callable,
];

/** Everything the rules look at for one firm. All of it comes from saved rows. */
export type Candidate = {
  firm: FirmRow;
  /** The current facts of the firm, by key. Only the keys of `LIST_FACT_KEYS`. */
  facts: Map<string, RuleFact>;
  status: string;
  inEarlierGroup: boolean;
  isExistingPartner: boolean;
  isDoNotContact: boolean;
  /** Normalised office addresses of the firm. Used to recognise two companies of one practice. */
  addressKeys?: string[];
  /** Firms a person marked as the same firm as this one. */
  sameAs?: string[];
  /** Firms flagged as a possible duplicate of this one, not yet decided by a person. */
  possibleSameAs?: string[];
  /**
   * Whether a phone number is known beyond the firm's own website: "map_listing" when its map listing
   * shows one right now, "none" when it shows none (or there is no listing), "not_checked" when the
   * listing could not be asked. Left empty until someone looks. The number itself is never kept.
   */
  callable?: "map_listing" | "none" | "not_checked";
};

function found(c: Candidate, key: string): RuleFact | null {
  const f = c.facts.get(key);
  return f && f.status === "found" ? f : null;
}

/** True when Companies House shows another company (not a person) as an owner. */
function hasCompanyOwner(owners: unknown): boolean {
  if (!Array.isArray(owners)) return false;
  return owners.some((o) => {
    const kind =
      typeof o === "object" && o !== null
        ? String((o as { kind?: unknown }).kind ?? "").toLowerCase()
        : "";
    return kind.includes("corporate") || kind.includes("legal") || kind === "company";
  });
}

export type Estimate = { total: number; weighted: number; clients: number | null };

/** The client estimate, or null. A shared or virtual office never gives an estimate. */
function estimateOf(c: Candidate, weights: Record<SectorId, number>): Estimate | null {
  const shared = found(c, FACT.sharedOffice)?.value as { shared?: unknown } | undefined;
  if (shared?.shared === true) return null;
  const v = found(c, FACT.estClientsInSectors)?.value as
    { total?: unknown; bySector?: unknown } | undefined;
  if (!v || typeof v.total !== "number" || !Number.isFinite(v.total)) return null;
  const bySector = (
    typeof v.bySector === "object" && v.bySector !== null ? v.bySector : null
  ) as Record<string, unknown> | null;
  // One company can carry business codes of two sectors, so the per-sector counts can add up to more
  // than the total. The order must follow the number people see: with equal weights it IS the total,
  // and other weights only scale it.
  const count = (s: SectorId) =>
    bySector && typeof bySector[s] === "number" ? (bySector[s] as number) : 0;
  const plainSum = SECTORS.reduce((sum, s) => sum + count(s), 0);
  const weightedSum = SECTORS.reduce((sum, s) => sum + count(s) * weights[s], 0);
  const weighted = plainSum > 0 ? (v.total * weightedSum) / plainSum : v.total;
  const clients = found(c, FACT.estClients)?.value;
  return { total: v.total, weighted, clients: typeof clients === "number" ? clients : null };
}

function websiteSectors(c: Candidate): SectorId[] {
  const v = found(c, FACT.webSectors)?.value;
  if (!Array.isArray(v)) return [];
  const named = v.map((x) =>
    typeof x === "object" && x !== null ? (x as { sector?: unknown }).sector : x,
  );
  return SECTORS.filter((s) => named.includes(s));
}

/** True when the firm's own website was read and says it is an accounting practice. */
function websiteConfirmsPractice(c: Candidate): boolean {
  return found(c, FACT.webIsPractice)?.value === true;
}

/** True when Companies House shows the firm as active with one of the accounting business codes. */
function registeredAsAccountingFirm(c: Candidate): boolean {
  if (c.firm.company_number === null) return false;
  const status = found(c, FACT.chStatus)?.value as { status?: unknown } | undefined;
  const codes = found(c, FACT.chSicCodes)?.value;
  return (
    status?.status === "active" &&
    Array.isArray(codes) &&
    codes.some((code) =>
      (SEARCH_SETTINGS.accountingSic as readonly string[]).includes(String(code)),
    )
  );
}

/**
 * The yes/no checks. Returns null when the firm passes, otherwise the first check it failed.
 * A firm is left out only for something we KNOW. Missing information is a question for the call.
 * The one thing a firm cannot lack is an anchor: a fact that says it is an accounting firm at all.
 */
export function failedCheck(c: Candidate, rules: ListRules): string | null {
  if (c.isDoNotContact) return "do not contact";
  if (c.isExistingPartner) return "already a partner";
  if (c.status !== "new") return "already contacted";
  if (c.inEarlierGroup) return "already in an earlier group";
  if (c.firm.company_number !== null) {
    const status = found(c, FACT.chStatus)?.value as { status?: unknown } | undefined;
    if (status && status.status !== "active") return "not active on Companies House";
  }
  if (found(c, FACT.webIsPractice)?.value === false)
    return "its website says it is not an accounting practice";
  if (found(c, FACT.webNationalChain)?.value === true) return "national chain";
  if (found(c, LENDER_OR_BROKER_KEY)?.value === true) return IS_LENDER_OR_BROKER;
  if (rules.financeOfferLeavesOut && found(c, FACT.webFinanceOffer)?.value === true)
    return "offers finance itself";
  if (hasCompanyOwner(found(c, FACT.chOwners)?.value)) return "owned by another company";
  const estimate = estimateOf(c, rules.sectorWeights);
  if (
    rules.minClientEstimate !== null &&
    estimate !== null &&
    estimate.total < rules.minClientEstimate
  ) {
    return "client estimate below the minimum";
  }
  if (!websiteConfirmsPractice(c) && !registeredAsAccountingFirm(c))
    return "nothing confirms it is an accounting firm";
  return null;
}

const SAME_PRACTICE = "same practice as another firm in the list";
const SAME_PRACTICE_EARLIER = "same practice as a firm in an earlier group";
const SAME_PRACTICE_NO_CALL = "same practice as a firm we must not call";

const IS_LENDER_OR_BROKER = "is itself a lender or finance broker";
/** Same key as in src/lib/extract/verify.ts; repeated here so the rules do not load the extractor. */
const LENDER_OR_BROKER_KEY = "web.is_lender_or_broker";
export const NO_PHONE = "no phone number found";
export const PHONE_NOT_CHECKED = "phone number could not be checked";
const POSSIBLE_DUPLICATE = "possible duplicate of another firm in the list";
const POSSIBLE_DUPLICATE_EARLIER = "possible duplicate of a firm in an earlier group";
const POSSIBLE_DUPLICATE_NO_CALL = "possible duplicate of a firm we must not call";

/**
 * The practice each firm belongs to: sorted firm ids, the firm itself included.
 * With `withPossible`, an undecided "possible duplicate" flag joins two firms as well: for placing firms
 * in a list a possible duplicate is treated as the same firm, so nobody is called twice.
 */
export function practicesOf(
  candidates: Candidate[],
  withPossible = false,
  withLinks = true,
): Map<string, string[]> {
  return groupPractices(
    candidates.map((c) => ({
      id: c.firm.id,
      addressKeys: c.addressKeys ?? [],
      people: peopleKeys(c.facts),
      sameAs: !withLinks
        ? []
        : withPossible
          ? [...(c.sameAs ?? []), ...(c.possibleSameAs ?? [])]
          : (c.sameAs ?? []),
    })),
  );
}

/** Which of two firms of one practice keeps the place. Negative when `a` is preferred. */
function comparePreferred(
  a: Candidate,
  b: Candidate,
  rules: ListRules,
  registeredFirst: boolean,
): number {
  // Tied by a link (a company and its map listing): the Companies House firm carries the estimate and the director names.
  const registered = (c: Candidate) => (c.firm.company_number !== null ? 1 : 0);
  if (registeredFirst && registered(a) !== registered(b)) return registered(b) - registered(a);
  const read = (c: Candidate) => (c.facts.has(FACT.webIsPractice) ? 1 : 0);
  if (read(a) !== read(b)) return read(b) - read(a);
  const total = (c: Candidate) => estimateOf(c, rules.sectorWeights)?.total ?? -1;
  if (total(a) !== total(b)) return total(b) - total(a);
  const born = (c: Candidate) => {
    const v = found(c, FACT.chIncorporatedOn)?.value;
    return typeof v === "string" && v ? v : "9999-99-99";
  };
  if (born(a) !== born(b)) return born(a) < born(b) ? -1 : 1;
  return a.firm.id < b.firm.id ? -1 : a.firm.id > b.firm.id ? 1 : 0;
}

/**
 * The verdict for every firm: null when it may be picked, otherwise the reason it is left out.
 * First each firm is checked by itself. Then one practice gets one place and one call:
 *  - if any firm of a practice is already in a group, the others are left out, in this and every later group;
 *  - if any firm of a practice is do-not-contact, a partner or already contacted, the others are left out too;
 *  - otherwise one firm of the practice is kept and the others are left out.
 * A firm flagged as a possible duplicate of another counts as the same practice here, until a person decides otherwise.
 */
export function checkAll(candidates: Candidate[], rules: ListRules): Map<string, string | null> {
  const verdict = new Map<string, string | null>(
    candidates.map((c) => [c.firm.id, failedCheck(c, rules)]),
  );
  const byId = new Map(candidates.map((c) => [c.firm.id, c]));
  const sure = practicesOf(candidates);
  const byAddress = practicesOf(candidates, false, false);
  const done = new Set<string>();
  for (const ids of practicesOf(candidates, true).values()) {
    if (ids.length < 2 || done.has(ids[0])) continue;
    done.add(ids[0]);
    const firms = ids.map((id) => byId.get(id)!);
    const passing = firms.filter((c) => verdict.get(c.firm.id) === null);
    // Held together by a link when address-plus-person alone would not make it one practice.
    const tiedByLink = byAddress.get(ids[0])!.length < ids.length;
    const inGroup = firms.filter((c) => c.inEarlierGroup);
    const noCall = firms.filter(
      (c) => c.isDoNotContact || c.isExistingPartner || c.status !== "new",
    );
    const kept =
      inGroup.length + noCall.length === 0
        ? [...passing].sort((a, b) => comparePreferred(a, b, rules, tiedByLink))[0]
        : undefined;
    // The reason says "same practice" only when that is established; a flag alone is called a possible duplicate.
    const surelyWith = (c: Candidate, others: Candidate[]) =>
      others.some((o) => sure.get(c.firm.id)!.includes(o.firm.id));
    for (const c of passing) {
      if (c === kept) continue;
      if (inGroup.length > 0)
        verdict.set(
          c.firm.id,
          surelyWith(c, inGroup) ? SAME_PRACTICE_EARLIER : POSSIBLE_DUPLICATE_EARLIER,
        );
      else if (noCall.length > 0)
        verdict.set(
          c.firm.id,
          surelyWith(c, noCall) ? SAME_PRACTICE_NO_CALL : POSSIBLE_DUPLICATE_NO_CALL,
        );
      else verdict.set(c.firm.id, surelyWith(c, [kept!]) ? SAME_PRACTICE : POSSIBLE_DUPLICATE);
    }
  }
  // No phone number, no call. A number on the website of the firm or of a sister company counts;
  // otherwise the answer of the map listing decides, when someone has asked for it.
  if (rules.needsPhone) {
    for (const c of candidates) {
      if (verdict.get(c.firm.id) !== null) continue;
      const state = phoneState(c, byId, sure);
      if (state === "none") verdict.set(c.firm.id, NO_PHONE);
      else if (state === "not_checked") verdict.set(c.firm.id, PHONE_NOT_CHECKED);
    }
  }
  return verdict;
}

/** How we know the practice can be phoned; undefined when nobody has looked at its map listing yet. */
function phoneState(
  c: Candidate,
  byId: Map<string, Candidate>,
  sure: Map<string, string[]>,
): "website" | Candidate["callable"] {
  const practice = (sure.get(c.firm.id) ?? [c.firm.id]).map((id) => byId.get(id)!);
  if (practice.some((f) => typeof found(f, FACT.webPhone)?.value === "string")) return "website";
  return c.callable;
}

/** The firms that passed everything and whose map listing has not been asked for a phone number yet. */
export function phoneUnknown(candidates: Candidate[], rules: ListRules): Set<string> {
  if (!rules.needsPhone) return new Set();
  const verdict = checkAll(candidates, rules);
  const byId = new Map(candidates.map((c) => [c.firm.id, c]));
  const sure = practicesOf(candidates);
  return new Set(
    candidates
      .filter((c) => verdict.get(c.firm.id) === null && phoneState(c, byId, sure) === undefined)
      .map((c) => c.firm.id),
  );
}

/**
 * What a place in the list is saved as. It always says what the firm is: a larger firm takes one of
 * the team places (the product decision: larger firms are kept), and is saved as "larger_firm".
 */
export type Slot = "solo" | "small_team" | "larger_firm" | "not_confirmed";

/** The slot a firm of this size label must be saved under, from rules version 4 on. Pure. */
export function slotForSize(
  sizeLabel: FirmRow["size_label"],
  rules: Pick<ListRules, "largerFirmOwnSlot">,
): Slot {
  if (sizeLabel === "solo") return "solo";
  if (sizeLabel === "not_confirmed") return "not_confirmed";
  if (sizeLabel === "larger_firm" && rules.largerFirmOwnSlot) return "larger_firm";
  return "small_team";
}

/** A solo place or a team place. Small teams and larger firms share the team places. */
const takesTeamPlace = (slot: Slot): boolean => slot === "small_team" || slot === "larger_firm";

export type Ranked = {
  firmId: string;
  slot: Slot;
  estimate: Estimate | null;
  sectors: SectorId[];
  /** What the reason sentence may and may not claim. Defaults describe a firm whose website confirmed it. */
  known?: {
    /** The website was read and says it is an accounting practice. */
    websiteConfirms: boolean;
    /** The website was read at all (an answer to the first question is saved, found or not). */
    websiteRead: boolean;
  };
};

/**
 * The one ordering used everywhere: firms with an estimate first, larger (weighted) estimate first;
 * then firms without one, more named sectors first. Ties go by firm id, so the order never changes by itself.
 */
export function compareRanked(a: Ranked, b: Ranked): number {
  if ((a.estimate !== null) !== (b.estimate !== null)) return a.estimate !== null ? -1 : 1;
  if (a.estimate && b.estimate && a.estimate.weighted !== b.estimate.weighted)
    return b.estimate.weighted - a.estimate.weighted;
  if (!a.estimate && !b.estimate && a.sectors.length !== b.sectors.length)
    return b.sectors.length - a.sectors.length;
  return a.firmId < b.firmId ? -1 : a.firmId > b.firmId ? 1 : 0;
}

function listWords(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function companies(n: number): string {
  return n === 1 ? "1 active company is" : `${n} active companies are`;
}

function toAsk(topics: string[]): string {
  return `${listWords(topics)} ${topics.length === 1 && topics[0] !== "sectors" ? "is" : "are"} to ask on the call`;
}

/**
 * One sentence, filled only from saved facts. A template cannot invent anything.
 * It never says a website confirmed something it did not: what is missing is named as a question for the call.
 */
export function buildReason(r: Ranked): string {
  let first: string;
  if (r.estimate && r.estimate.clients !== null) {
    first = `About ${companies(r.estimate.clients)} registered at this firm's address (estimate), ${r.estimate.total} in Capzy's sectors`;
  } else if (r.estimate) {
    const n = r.estimate.total;
    first = `About ${n === 1 ? "1 active company" : `${n} active companies`} in Capzy's sectors ${n === 1 ? "is" : "are"} registered at this firm's address (estimate)`;
  } else {
    first = "No client estimate for this firm";
  }
  const known = r.known ?? { websiteConfirms: true, websiteRead: true };
  const missing = [
    ...(r.sectors.length === 0 ? ["sectors"] : []),
    ...(r.slot === "not_confirmed" ? ["team size"] : []),
  ];

  if (!known.websiteConfirms) {
    // Only Companies House vouches for this firm.
    const website = known.websiteRead
      ? "its website does not say whether it is an accounting practice"
      : "no website of this firm has been read";
    const names =
      r.sectors.length > 0
        ? `; its website names ${listWords(r.sectors.map((s) => SECTOR_LABEL[s].toLowerCase()))}`
        : "";
    const ask = known.websiteRead ? missing : [...new Set(["sectors", ...missing])];
    return `${first}; it is registered on Companies House as an accounting firm, and ${website}${ask.length > 0 ? `, so ${toAsk(ask)}` : ""}${names}.`;
  }
  const second =
    r.sectors.length > 0
      ? `its website names ${listWords(r.sectors.map((s) => SECTOR_LABEL[s].toLowerCase()))}`
      : "none of Capzy's sectors was found on its website";
  return `${first}, and ${second}${missing.length > 0 ? `; ${toAsk(missing)}` : ""}.`;
}

export type Selection = {
  members: { firm_id: string; position: number; slot: Slot; reason: string }[];
  note: string | null;
  passed: { solo: number; small_team: number; not_confirmed: number };
};

function rank(c: Candidate, rules: ListRules): Ranked {
  return {
    firmId: c.firm.id,
    // Larger firms compete for the team places, and are saved as what they are.
    // National chains were already left out by the checks.
    slot: slotForSize(c.firm.size_label, rules),
    estimate: estimateOf(c, rules.sectorWeights),
    sectors: websiteSectors(c),
    known: {
      websiteConfirms: websiteConfirmsPractice(c),
      websiteRead: c.facts.has(FACT.webIsPractice),
    },
  };
}

/**
 * Applies the checks, takes the best of each type, and merges them into one list by the same ordering.
 * Firms whose size is not confirmed only fill places the two types left empty; they never push out a confirmed firm.
 */
export function selectGroup(candidates: Candidate[], rules: ListRules): Selection {
  const verdict = checkAll(candidates, rules);
  const ranked = candidates
    .filter((c) => verdict.get(c.firm.id) === null)
    .map((c) => rank(c, rules));
  ranked.sort(compareRanked);
  const solo = ranked.filter((r) => r.slot === "solo");
  const team = ranked.filter((r) => takesTeamPlace(r.slot));
  const unknown = ranked.filter((r) => r.slot === "not_confirmed");
  const confirmed = [...solo.slice(0, rules.soloCount), ...team.slice(0, rules.teamCount)]
    .sort(compareRanked)
    .slice(0, rules.groupSize);
  const places = Math.min(rules.soloCount + rules.teamCount, rules.groupSize) - confirmed.length;
  const fill = unknown.slice(0, Math.max(places, 0));
  const chosen = [...confirmed, ...fill].sort(compareRanked);

  const notes: string[] = [];
  if (solo.length < rules.soloCount)
    notes.push(
      `Only ${solo.length} solo ${solo.length === 1 ? "firm" : "firms"} passed the checks.`,
    );
  if (team.length < rules.teamCount)
    notes.push(
      `Only ${team.length} team ${team.length === 1 ? "firm" : "firms"} passed the checks.`,
    );
  if (fill.length > 0) {
    notes.push(
      `${fill.length} ${fill.length === 1 ? "firm has" : "firms have"} a size we could not confirm; ask on the call.`,
    );
  }

  return {
    members: chosen.map((r, i) => ({
      firm_id: r.firmId,
      position: i + 1,
      slot: r.slot,
      reason: buildReason(r),
    })),
    note: notes.length > 0 ? notes.join(" ") : null,
    passed: { solo: solo.length, small_team: team.length, not_confirmed: unknown.length },
  };
}

/** What is still unknown about a firm that passed: each item becomes a question on the call sheet. */
export function missingInfo(c: Candidate): string[] {
  const missing: string[] = [];
  if (!websiteConfirmsPractice(c)) missing.push("is_practice");
  if (websiteSectors(c).length === 0) missing.push("sectors");
  if (c.firm.size_label === "not_confirmed") missing.push("team_size");
  if (!found(c, FACT.webBody)) missing.push("professional_body");
  if (!found(c, FACT.webFinanceOffer)) missing.push("finance_offer");
  return missing;
}

/** Counts for a dry run: who passes, who is left out and why. Nothing is saved. */
export function tallyChecks(candidates: Candidate[], rules: ListRules) {
  const leftOut: Record<string, number> = {};
  const passedBySize: Record<string, number> = {};
  const missingCounts: Record<string, number> = {};
  let passed = 0;
  let fullInformation = 0;
  const verdict = checkAll(candidates, rules);
  for (const c of candidates) {
    const reason = verdict.get(c.firm.id) ?? null;
    if (reason !== null) {
      leftOut[reason] = (leftOut[reason] ?? 0) + 1;
      continue;
    }
    passed++;
    passedBySize[c.firm.size_label] = (passedBySize[c.firm.size_label] ?? 0) + 1;
    // The finance question is always asked in step 5 of the script, so it does not count as a gap here.
    const missing = missingInfo(c).filter((m) => m !== "finance_offer");
    if (missing.length === 0) fullInformation++;
    for (const m of missing) missingCounts[m] = (missingCounts[m] ?? 0) + 1;
  }
  return {
    total: candidates.length,
    passed,
    fullInformation,
    somethingToAsk: passed - fullInformation,
    passedBySize,
    missingCounts,
    leftOut,
  };
}

export type NumberNeeded = {
  firmId: string;
  name: string;
  estimate: Estimate | null;
  sizeLabel: string;
  reason: string;
};

/** Firms that passed every other check but have no phone number, in the same order as the list. */
export function numberNeededAmong(
  candidates: Candidate[],
  rules: ListRules,
  limit: number,
): NumberNeeded[] {
  const verdict = checkAll(candidates, rules);
  const byId = new Map(candidates.map((c) => [c.firm.id, c]));
  return candidates
    .filter((c) => verdict.get(c.firm.id) === NO_PHONE)
    .map((c) => rank(c, rules))
    .sort(compareRanked)
    .slice(0, Math.max(limit, 0))
    .map((r) => {
      const c = byId.get(r.firmId)!;
      return {
        firmId: r.firmId,
        name: c.firm.name,
        estimate: r.estimate,
        sizeLabel: c.firm.size_label,
        reason: buildReason(r),
      };
    });
}
