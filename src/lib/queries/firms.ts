import { displayActor } from "@/lib/auth/actor-name";
import type { GroupView } from "@/lib/contracts";
import { db, must } from "@/lib/db";
import { FACT, type FactRow } from "@/lib/facts";
import { currentGroup } from "@/lib/pick";
import { FINANCE_TAG, helpsRaiseFinance } from "@/lib/playbook";
import { siblingsOf } from "@/lib/search/practice";
import { STATUS_LABEL, formatDay, formatTime } from "./format";

export type City = { cityKey: string; cityLabel: string };

/** Cities that have been searched, newest first. */
export async function getCities(): Promise<City[]> {
  const rows = must(
    await db()
      .from("search_run")
      .select("city_key, city_label")
      .order("started_at", { ascending: false })
      .limit(1000),
  ) as { city_key: string; city_label: string }[];
  const seen = new Map<string, City>();
  for (const row of rows)
    if (!seen.has(row.city_key))
      seen.set(row.city_key, { cityKey: row.city_key, cityLabel: row.city_label });
  return [...seen.values()];
}

export type StatusKey =
  | "notes_missing"
  | "reserved"
  | "new"
  | "no_answer"
  | "call_back"
  | "joined"
  | "not_interested"
  | "do_not_contact";

export type FirmListRow = {
  firmId: string;
  position: number;
  name: string;
  reason: string;
  sizeLabel: "solo" | "small_team" | "larger_firm" | "not_confirmed";
  /** Estimated clients in the target sectors. Null means no estimate. */
  clientsInSectors: number | null;
  callLabel: "not_checked" | "ok_to_call" | "do_not_call";
  statusKey: StatusKey;
  statusText: string;
  /** When the status last changed. Null while the firm is still new. */
  statusChangedAt: string | null;
  /** True when the status was written by the result of a simulated call. */
  statusSimulated: boolean;
  /** The status in one or two words, from a fixed list. The longer `statusText` (who, which date) is the row's hover text. */
  statusShort: string;
  notesMissing: boolean;
  possibleDuplicate: boolean;
  /** Positive hints from the firm's own website, as short chips. */
  tags: string[];
};

export type FirmList = {
  groupId: string;
  seq: number;
  rulesVersion: number;
  note: string | null;
  isDemo: boolean;
  rows: FirmListRow[];
};

const STATUS_SHORT: Record<StatusKey, string> = {
  notes_missing: "Notes missing",
  reserved: "Reserved",
  new: "New",
  no_answer: "No answer",
  call_back: "Call back",
  joined: "Joined",
  not_interested: "Not interested",
  do_not_contact: "Do not contact",
};

/** A firm nobody has touched has no "last change" worth showing. */
function changedAt(status: StatusRow | undefined): string | null {
  if (!status) return null;
  const untouched = status.status === "new" && !status.reserved_by && !status.notes_missing;
  return untouched ? null : status.updated_at;
}

type StatusRow = {
  firm_id: string;
  status: string;
  reserved_by: string | null;
  reserved_until: string | null;
  callback_at: string | null;
  callback_owner: string | null;
  notes_missing: boolean;
  updated_at: string;
  status_is_simulated?: boolean;
};

export function describeStatus(
  status: StatusRow | undefined,
  openCall: { actor: string } | undefined,
  nowMs: number,
): { statusKey: StatusKey; statusText: string; notesMissing: boolean } {
  if (!status) return { statusKey: "new", statusText: STATUS_LABEL.new, notesMissing: false };
  if (status.status === "do_not_contact") {
    return {
      statusKey: "do_not_contact",
      statusText: STATUS_LABEL.do_not_contact,
      notesMissing: false,
    };
  }
  const reserved =
    !!status.reserved_by &&
    !!status.reserved_until &&
    new Date(status.reserved_until).getTime() > nowMs;
  // A call that was opened and never given a result, after its hour has passed, also counts as notes missing.
  const abandoned = !!openCall && !reserved;
  if (status.notes_missing || abandoned) {
    const who = abandoned && openCall ? ` (call by ${displayActor(openCall.actor)})` : "";
    return { statusKey: "notes_missing", statusText: `Notes missing${who}`, notesMissing: true };
  }
  if (reserved)
    return {
      statusKey: "reserved",
      statusText: `Reserved by ${displayActor(status.reserved_by)}`,
      notesMissing: false,
    };
  if (status.status === "call_back") {
    const owner = status.callback_owner ? `, ${displayActor(status.callback_owner)}` : "";
    return {
      statusKey: "call_back",
      statusText: `Call back ${formatDay(status.callback_at)}${owner}`,
      notesMissing: false,
    };
  }
  const key = (status.status in STATUS_LABEL ? status.status : "new") as StatusKey;
  return { statusKey: key, statusText: STATUS_LABEL[key] ?? status.status, notesMissing: false };
}

/**
 * The current group of up to 20 for a city, read only from the database.
 * `known` is the answer of `currentGroup` for this city when the caller has it already.
 */
export async function getFirmList(
  cityKey: string,
  known?: GroupView | null,
): Promise<FirmList | null> {
  const group = known === undefined ? await currentGroup(cityKey) : known;
  if (!group) return null;
  const ids = group.members.map((m) => m.firmId);
  const base = {
    groupId: group.groupId,
    seq: group.seq,
    rulesVersion: group.rulesVersion,
    note: group.note,
    isDemo: false, // `currentGroup` returns real groups only
  };
  if (ids.length === 0) return { ...base, rows: [] };

  const [firms, statuses, facts, openCalls, linksA, linksB, financeFacts] = await Promise.all([
    db().from("firm").select("id, name, size_label, call_label").in("id", ids),
    db()
      .from("firm_status")
      .select(
        "firm_id, status, reserved_by, reserved_until, callback_at, callback_owner, notes_missing, updated_at, status_is_simulated",
      )
      .in("firm_id", ids),
    db()
      .from("fact")
      .select("firm_id, status, value")
      .eq("key", FACT.estClientsInSectors)
      .is("superseded_at", null)
      .is("removed_at", null)
      .in("firm_id", ids),
    db().from("sales_call").select("firm_id, actor").is("ended_at", null).in("firm_id", ids),
    db().from("firm_link").select("firm_a").eq("state", "possible").in("firm_a", ids),
    db().from("firm_link").select("firm_b").eq("state", "possible").in("firm_b", ids),
    db()
      .from("fact")
      .select("*")
      .eq("key", FACT.webFinanceOffer)
      .is("superseded_at", null)
      .is("removed_at", null)
      .in("firm_id", ids),
  ]);
  // The rule for the tag is the playbook's; here it is only asked per firm.
  const raisesFinance = new Set(
    (must(financeFacts) as FactRow[])
      .filter((fact) => helpsRaiseFinance(new Map([[fact.key, fact]])))
      .map((fact) => fact.firm_id),
  );
  const firmById = new Map(
    (
      must(firms) as {
        id: string;
        name: string;
        size_label: FirmListRow["sizeLabel"];
        call_label: FirmListRow["callLabel"];
      }[]
    ).map((f) => [f.id, f]),
  );
  const statusById = new Map((must(statuses) as StatusRow[]).map((s) => [s.firm_id, s]));
  const estimateById = new Map<string, number | null>();
  for (const fact of must(facts) as { firm_id: string; status: string; value: unknown }[]) {
    const total =
      fact.status === "found" ? (fact.value as { total?: unknown } | null)?.total : null;
    estimateById.set(fact.firm_id, typeof total === "number" ? total : null);
  }
  const openById = new Map(
    (must(openCalls) as { firm_id: string; actor: string }[]).map((c) => [c.firm_id, c]),
  );
  const duplicates = new Set<string>([
    ...(must(linksA) as { firm_a: string }[]).map((l) => l.firm_a),
    ...(must(linksB) as { firm_b: string }[]).map((l) => l.firm_b),
  ]);

  const now = Date.now();
  const rows: FirmListRow[] = [];
  for (const member of group.members) {
    const firm = firmById.get(member.firmId);
    if (!firm) continue;
    const described = describeStatus(statusById.get(firm.id), openById.get(firm.id), now);
    rows.push({
      firmId: firm.id,
      position: member.position,
      name: firm.name,
      reason: member.reason,
      sizeLabel: firm.size_label,
      clientsInSectors: estimateById.get(firm.id) ?? null,
      callLabel: firm.call_label,
      possibleDuplicate: duplicates.has(firm.id),
      tags: raisesFinance.has(firm.id) ? [FINANCE_TAG] : [],
      ...described,
      statusShort: STATUS_SHORT[described.statusKey],
      statusChangedAt: changedAt(statusById.get(firm.id)),
      statusSimulated: statusById.get(firm.id)?.status_is_simulated === true,
    });
  }
  rows.sort((a, b) => a.position - b.position);
  return { ...base, rows };
}

// ---- one firm ---------------------------------------------------------------

export type FirmPageData = {
  firm: {
    id: string;
    name: string;
    companyNumber: string | null;
    sizeLabel: FirmListRow["sizeLabel"];
    callLabel: FirmListRow["callLabel"];
    legalForm: string | null;
    /** Only used to load the Google listing live on the firm page. */
    googlePlaceId: string | null;
  };
  /** The firm's own website, from the pages we read and saved. Null when no page was read. */
  website: { origin: string; readAt: string; pages: number } | null;
  /** `detail` is the status with its particulars, for the page header: who reserved it and until when, or the call-back date. */
  status: {
    statusKey: StatusKey;
    statusText: string;
    notesMissing: boolean;
    raw: string;
    simulated: boolean;
    detail: string;
  };
  /** Where the firm is. Postcode for registered companies, only the area for others. */
  places: string[];
  facts: FactRow[];
  possibleDuplicates: { firmId: string; name: string; matchedOn: string[] }[];
  listPlace: { position: number; reason: string; cityKey: string; isDemo: boolean } | null;
  /**
   * Set when this firm is not in a list itself but another company of the same practice is:
   * one call covers both, so the call is made from that firm's page.
   */
  samePracticeAs: { firmId: string; name: string } | null;
  openCall: { id: string; actor: string; startedAt: string } | null;
  history: { at: string; text: string; simulated: boolean; callId: string | null }[];
};

/**
 * The website row of the firm page, built from the pages we read ourselves, never from an address a listing gave us.
 * `pages` are newest first. The site is the address most pages are on; `readAt` is the latest reading.
 */
export function websiteFromPages(
  pages: { url: string; fetched_at: string }[],
): FirmPageData["website"] {
  const pageUrls = new Map<string, string>(); // page address -> when it was last read
  const originCount = new Map<string, number>();
  for (const page of pages) {
    if (pageUrls.has(page.url)) continue;
    try {
      const parsed = new URL(page.url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
      pageUrls.set(page.url, page.fetched_at);
      originCount.set(parsed.origin, (originCount.get(parsed.origin) ?? 0) + 1);
    } catch {
      // not an address: skipped
    }
  }
  const origin = [...originCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  return origin
    ? { origin, readAt: [...pageUrls.values()].sort().at(-1) as string, pages: pageUrls.size }
    : null;
}

export async function getFirmPage(firmId: string): Promise<FirmPageData | null> {
  const firm = must(
    await db()
      .from("firm")
      .select("id, name, company_number, size_label, call_label, legal_form, google_place_id")
      .eq("id", firmId)
      .maybeSingle(),
  ) as {
    id: string;
    name: string;
    company_number: string | null;
    size_label: FirmListRow["sizeLabel"];
    call_label: FirmListRow["callLabel"];
    legal_form: string | null;
    google_place_id: string | null;
  } | null;
  if (!firm) return null;

  const [status, offices, facts, linksA, linksB, places, openCalls, changes, pages] =
    await Promise.all([
      db()
        .from("firm_status")
        .select(
          "firm_id, status, reserved_by, reserved_until, callback_at, callback_owner, notes_missing, status_is_simulated",
        )
        .eq("firm_id", firmId)
        .maybeSingle(),
      db().from("firm_office").select("postcode, area").eq("firm_id", firmId).limit(50),
      db()
        .from("fact")
        .select("*")
        .eq("firm_id", firmId)
        .is("superseded_at", null)
        .is("removed_at", null)
        .limit(200),
      db()
        .from("firm_link")
        .select("firm_b, matched_on")
        .eq("state", "possible")
        .eq("firm_a", firmId)
        .limit(20),
      db()
        .from("firm_link")
        .select("firm_a, matched_on")
        .eq("state", "possible")
        .eq("firm_b", firmId)
        .limit(20),
      db()
        .from("group_member")
        .select("position, reason, firm_group!inner(city_key, is_demo, created_at)")
        .eq("firm_id", firmId)
        .limit(50),
      db()
        .from("sales_call")
        .select("id, actor, started_at")
        .eq("firm_id", firmId)
        .is("ended_at", null)
        .limit(1),
      db()
        .from("status_change")
        .select("at, event, to_status, actor, call_id")
        .eq("firm_id", firmId)
        .order("at", { ascending: false })
        .limit(20),
      db()
        .from("page_snapshot")
        .select("url, fetched_at")
        .eq("firm_id", firmId)
        .order("fetched_at", { ascending: false })
        .limit(500),
    ]);

  const openCall = (must(openCalls) as { id: string; actor: string; started_at: string }[])[0];
  const statusRow = must(status) as StatusRow | null;
  const described = describeStatus(statusRow ?? undefined, openCall, Date.now());

  const onCompaniesHouse = !!firm.company_number;
  const placeSet = new Set<string>();
  for (const office of must(offices) as { postcode: string; area: string | null }[]) {
    // A firm that is not a registered company may work from a home: show the area only.
    const text = onCompaniesHouse ? office.postcode : office.area;
    if (text) placeSet.add(text);
  }

  const links = [
    ...(must(linksA) as { firm_b: string; matched_on: string[] }[]).map((l) => ({
      other: l.firm_b,
      matchedOn: l.matched_on,
    })),
    ...(must(linksB) as { firm_a: string; matched_on: string[] }[]).map((l) => ({
      other: l.firm_a,
      matchedOn: l.matched_on,
    })),
  ];
  let possibleDuplicates: FirmPageData["possibleDuplicates"] = [];
  if (links.length > 0) {
    const others = must(
      await db()
        .from("firm")
        .select("id, name")
        .in(
          "id",
          links.map((l) => l.other),
        ),
    ) as { id: string; name: string }[];
    const nameById = new Map(others.map((o) => [o.id, o.name]));
    possibleDuplicates = links.map((l) => ({
      firmId: l.other,
      name: nameById.get(l.other) ?? "another record",
      matchedOn: l.matchedOn,
    }));
  }

  type PlaceRow = {
    position: number;
    reason: string;
    firm_group:
      | { city_key: string; is_demo: boolean; created_at: string }
      | { city_key: string; is_demo: boolean; created_at: string }[];
  };
  const placeRows = (must(places) as PlaceRow[])
    .map((p) => ({ ...p, group: Array.isArray(p.firm_group) ? p.firm_group[0] : p.firm_group }))
    .filter((p) => p.group)
    .sort(
      (a, b) =>
        Number(a.group.is_demo) - Number(b.group.is_demo) ||
        b.group.created_at.localeCompare(a.group.created_at),
    );
  const place = placeRows[0];

  // A company outside the list may belong to a practice that is in it. The same-practice rule is the search library's.
  let samePracticeAs: FirmPageData["samePracticeAs"] = null;
  if (!place) {
    const siblings = await siblingsOf(firmId);
    if (siblings.length > 0) {
      const listed = must(
        await db()
          .from("group_member")
          .select("firm_id, firm!inner(name), firm_group!inner(is_demo, created_at)")
          .in("firm_id", siblings)
          .limit(100),
      ) as unknown as {
        firm_id: string;
        firm: { name: string } | { name: string }[];
        firm_group:
          { is_demo: boolean; created_at: string } | { is_demo: boolean; created_at: string }[];
      }[];
      const best = listed
        .map((row) => ({
          firmId: row.firm_id,
          firm: Array.isArray(row.firm) ? row.firm[0] : row.firm,
          group: Array.isArray(row.firm_group) ? row.firm_group[0] : row.firm_group,
        }))
        .filter((row) => row.firm && row.group)
        .sort(
          (a, b) =>
            Number(a.group.is_demo) - Number(b.group.is_demo) ||
            b.group.created_at.localeCompare(a.group.created_at),
        )[0];
      if (best) samePracticeAs = { firmId: best.firmId, name: best.firm.name };
    }
  }

  const eventText: Record<string, string> = {
    call_started: "Call started",
    result_saved: "Result saved",
    reopened: "Reopened",
  };
  const changeRows = must(changes) as {
    at: string;
    event: string;
    to_status: string;
    actor: string;
    call_id: string | null;
  }[];
  const changeCallIds = [
    ...new Set(changeRows.map((c) => c.call_id).filter((id): id is string => !!id)),
  ];
  const simulatedCalls = new Set(
    changeCallIds.length > 0
      ? (
          must(
            await db()
              .from("sales_call")
              .select("id")
              .in("id", changeCallIds)
              .eq("is_simulated", true),
          ) as { id: string }[]
        ).map((c) => c.id)
      : [],
  );
  const history = changeRows.map((c) => ({
    at: c.at,
    simulated: !!c.call_id && simulatedCalls.has(c.call_id),
    callId: c.call_id,
    text: `${eventText[c.event] ?? c.event}${c.event === "result_saved" ? `: ${STATUS_LABEL[c.to_status] ?? c.to_status}` : ""}, by ${displayActor(c.actor)}`,
  }));

  const website = websiteFromPages(must(pages) as { url: string; fetched_at: string }[]);

  return {
    firm: {
      id: firm.id,
      name: firm.name,
      companyNumber: firm.company_number,
      sizeLabel: firm.size_label,
      callLabel: firm.call_label,
      legalForm: firm.legal_form,
      googlePlaceId: firm.google_place_id,
    },
    website,
    status: {
      ...described,
      raw: statusRow?.status ?? "new",
      simulated: statusRow?.status_is_simulated === true,
      detail:
        described.statusKey === "reserved" && statusRow
          ? `Reserved by ${displayActor(statusRow.reserved_by)} until ${formatTime(statusRow.reserved_until)}`
          : described.statusKey === "call_back" && statusRow
            ? `Call back on ${formatDay(statusRow.callback_at)}${statusRow.callback_owner ? `, ${displayActor(statusRow.callback_owner)}` : ""}`
            : described.statusText,
    },
    places: [...placeSet],
    facts: must(facts) as FactRow[],
    possibleDuplicates,
    samePracticeAs,
    listPlace: place
      ? {
          position: place.position,
          reason: place.reason,
          cityKey: place.group.city_key,
          isDemo: place.group.is_demo,
        }
      : null,
    openCall: openCall
      ? { id: openCall.id, actor: openCall.actor, startedAt: openCall.started_at }
      : null,
    history,
  };
}
