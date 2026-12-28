import { existsSync, readFileSync } from "node:fs";
import { callsAreSimulated } from "../calls/mode";
import path from "node:path";
import { backgroundWorkAge, isLate, waitedText } from "../background/due";
import type { CheckResult, GroupView, RunChecks } from "../contracts";
import { db, must } from "../db";
import { fetchPageText, type FetchLike } from "../extract/fetch-pages";
import { quoteIsInText } from "../extract/text";
import { FACT, type FactRow } from "../facts";
import { currentGroup } from "../pick";
import { inParallel } from "../in-parallel";
import { LEARNING_SETTINGS } from "../learning/settings";
import { allRows, chunks, loadCurrentFacts, loadFirms, type FirmRow } from "../pick/data";
import { SEARCH_SETTINGS } from "../search/settings";
import { PLACES_ONLY_NAME } from "../search/store";
import { findContactCode, findNames, readSourceFiles, type Hit } from "./scan";

const CHECK_SETTINGS = {
  /** At most this many outside requests in one run of the "open the sources again" check. */
  maxSourceRequests: 60,
  /** How many of them run at the same time. */
  parallelRequests: 6,
  companiesHouseTimeoutMs: 10_000,
  /** A saved name shorter than this is too short to search for in code without false alarms. */
  minNameChars: 4,
  maxListed: 8,
} as const;

export type CheckDeps = {
  /** Replaces the network in tests. */
  fetchImpl?: FetchLike;
  /** The folder that holds `src/` and `scripts/`. Defaults to where the app runs. */
  root?: string;
  companiesHouseKey?: string | null;
};

type Outcome = { status: CheckResult["status"]; detail: string };
type Ctx = {
  cityKey: string;
  group: GroupView | null;
  firmIds: string[];
  deps: Required<Pick<CheckDeps, "fetchImpl" | "root">> & { companiesHouseKey: string | null };
};

const NO_GROUP: Outcome = {
  status: "not_run",
  detail: "No group has been picked for this city yet.",
};

function listed(items: string[]): string {
  const shown = items.slice(0, CHECK_SETTINGS.maxListed).join("; ");
  return items.length > CHECK_SETTINGS.maxListed
    ? `${shown}; and ${items.length - CHECK_SETTINGS.maxListed} more`
    : shown;
}

function allFacts(byFirm: Map<string, Map<string, FactRow>>): FactRow[] {
  return [...byFirm.values()].flatMap((m) => [...m.values()]);
}

async function removeFact(factId: string, reason: string): Promise<void> {
  must(
    await db()
      .from("fact")
      .update({ removed_at: new Date().toISOString(), removed_reason: reason })
      .eq("id", factId)
      .is("removed_at", null),
  );
}

// 1 -------------------------------------------------------------------------
async function factsHaveSources(ctx: Ctx): Promise<Outcome> {
  if (!ctx.group) return NO_GROUP;
  const facts = allFacts(await loadCurrentFacts(ctx.firmIds));
  const problems: string[] = [];
  for (const f of facts) {
    if (!f.fetched_at) problems.push(`${f.key} of firm ${f.firm_id} has no date`);
    if (f.status === "found" && !f.source_url)
      problems.push(`${f.key} of firm ${f.firm_id} has no source link`);
    if (f.key.startsWith("estimate.") && !f.is_estimate)
      problems.push(`${f.key} of firm ${f.firm_id} is not marked as an estimate`);
  }
  if (problems.length > 0) return { status: "fail", detail: listed(problems) };
  const estimates = facts.filter((f) => f.key.startsWith("estimate.")).length;
  return {
    status: "pass",
    detail: `${facts.length} facts of ${ctx.firmIds.length} firms checked: each has a date, each found fact has a source link, and all ${estimates} estimates are marked "estimate".`,
  };
}

/** The quotes of one website fact, each with the saved page it must be found in. */
function quotesOf(f: FactRow): { quote: string; snapshotId: string | null; url: string | null }[] {
  if (f.key === FACT.webSectors && Array.isArray(f.value)) {
    return (f.value as { quote?: unknown; page_snapshot_id?: unknown; url?: unknown }[]).map(
      (s) => ({
        quote: typeof s.quote === "string" ? s.quote : "",
        snapshotId: typeof s.page_snapshot_id === "string" ? s.page_snapshot_id : null,
        url: typeof s.url === "string" ? s.url : null,
      }),
    );
  }
  return [{ quote: f.quote ?? "", snapshotId: f.page_snapshot_id, url: f.source_url }];
}

function websiteFacts(byFirm: Map<string, Map<string, FactRow>>): FactRow[] {
  return allFacts(byFirm).filter((f) => f.source === "website" && f.status === "found");
}

// 2 -------------------------------------------------------------------------
async function quotesInSavedPages(ctx: Ctx): Promise<Outcome> {
  if (!ctx.group) return NO_GROUP;
  const facts = websiteFacts(await loadCurrentFacts(ctx.firmIds));
  const snapshotIds = [
    ...new Set(
      facts.flatMap((f) => quotesOf(f).map((q) => q.snapshotId)).filter((id): id is string => !!id),
    ),
  ];
  const pageText = new Map<string, string>();
  for (const ids of chunks(snapshotIds, 50)) {
    const rows = must(
      await db().from("page_snapshot").select("id, content_text").in("id", ids),
    ) as { id: string; content_text: string }[];
    for (const r of rows) pageText.set(r.id, r.content_text);
  }
  const removed: string[] = [];
  let quotes = 0;
  for (const f of facts) {
    const parts = quotesOf(f);
    quotes += parts.length;
    const bad =
      parts.length === 0 ||
      parts.some(
        (q) =>
          !q.snapshotId ||
          !pageText.has(q.snapshotId) ||
          !quoteIsInText(q.quote, pageText.get(q.snapshotId)!),
      );
    if (bad) {
      await removeFact(f.id, "The quote is not in the saved text of its page.");
      removed.push(`${f.key} of firm ${f.firm_id}`);
    }
  }
  if (removed.length > 0)
    return {
      status: "fail",
      detail: `Removed ${removed.length} facts whose quote is not in the saved page: ${listed(removed)}`,
    };
  if (facts.length === 0)
    return { status: "not_run", detail: "The firms in this group have no website facts yet." };
  return {
    status: "pass",
    detail: `${quotes} quotes of ${facts.length} website facts are each an exact piece of the saved page text.`,
  };
}

// 3 -------------------------------------------------------------------------
async function sourcesReopened(ctx: Ctx): Promise<Outcome> {
  if (!ctx.group) return NO_GROUP;
  const byFirm = await loadCurrentFacts(ctx.firmIds);
  const firms = new Map((await loadFirms(ctx.firmIds)).map((f) => [f.id, f] as [string, FirmRow]));
  let budget = CHECK_SETTINGS.maxSourceRequests;
  let opened = 0;
  let skippedForLimit = 0;
  const unreachable: string[] = [];
  const removed: string[] = [];
  const notes: string[] = [];

  // Companies House: the company status, through its API.
  const chFacts = allFacts(byFirm).filter(
    (f) => f.key === FACT.chStatus && f.status === "found" && firms.get(f.firm_id)?.company_number,
  );
  if (!ctx.deps.companiesHouseKey) {
    if (chFacts.length > 0)
      notes.push(
        `Companies House was not opened again for ${chFacts.length} firms: its API key is not set.`,
      );
  } else {
    const todo = chFacts.slice(0, budget);
    skippedForLimit += chFacts.length - todo.length;
    budget -= todo.length;
    const auth = `Basic ${Buffer.from(`${ctx.deps.companiesHouseKey}:`).toString("base64")}`;
    await inParallel(todo, CHECK_SETTINGS.parallelRequests, async (f) => {
      const number = firms.get(f.firm_id)!.company_number!;
      try {
        const res = await ctx.deps.fetchImpl(
          `https://api.company-information.service.gov.uk/company/${encodeURIComponent(number)}`,
          {
            headers: { authorization: auth },
            signal: AbortSignal.timeout(CHECK_SETTINGS.companiesHouseTimeoutMs),
          },
        );
        if (!res.ok) {
          unreachable.push(`Companies House, firm ${f.firm_id} (status ${res.status})`);
          return;
        }
        const live = ((await res.json()) as { company_status?: unknown }).company_status;
        opened++;
        const saved = (f.value as { status?: unknown } | null)?.status;
        if (live !== saved) {
          await removeFact(
            f.id,
            `Companies House now shows "${String(live)}", we had saved "${String(saved)}".`,
          );
          removed.push(`${f.key} of firm ${f.firm_id}`);
        }
      } catch {
        unreachable.push(`Companies House, firm ${f.firm_id}`);
      }
    });
  }

  // Websites: every quote must still be on the live page it was copied from.
  const byUrl = new Map<string, { firmId: string; checks: { fact: FactRow; quote: string }[] }>();
  for (const f of websiteFacts(byFirm)) {
    for (const q of quotesOf(f)) {
      if (!q.url) continue;
      if (!byUrl.has(q.url)) byUrl.set(q.url, { firmId: f.firm_id, checks: [] });
      byUrl.get(q.url)!.checks.push({ fact: f, quote: q.quote });
    }
  }
  const urls = [...byUrl.keys()].sort();
  const todo = urls.slice(0, Math.max(budget, 0));
  skippedForLimit += urls.length - todo.length;
  const removedIds = new Set<string>();
  await inParallel(todo, CHECK_SETTINGS.parallelRequests, async (url) => {
    const entry = byUrl.get(url)!;
    let domain = firms.get(entry.firmId)?.website_domain ?? null;
    try {
      domain = domain ?? new URL(url).hostname;
    } catch {
      unreachable.push(url);
      return;
    }
    const page = await fetchPageText(url, domain, ctx.deps.fetchImpl);
    if (!page.ok) {
      unreachable.push(`${url} (${page.reason})`);
      return;
    }
    opened++;
    for (const c of entry.checks) {
      if (removedIds.has(c.fact.id) || quoteIsInText(c.quote, page.text)) continue;
      removedIds.add(c.fact.id);
      await removeFact(c.fact.id, "The quote is no longer on the live page.");
      removed.push(`${c.fact.key} of firm ${c.fact.firm_id}`);
    }
  });

  if (skippedForLimit > 0)
    notes.push(
      `${skippedForLimit} links were not opened: the limit is ${CHECK_SETTINGS.maxSourceRequests} requests per run.`,
    );
  if (unreachable.length > 0)
    notes.push(
      `${unreachable.length} could not be opened, so nothing was concluded about them: ${listed(unreachable)}.`,
    );
  const tail = notes.length > 0 ? ` ${notes.join(" ")}` : "";
  if (removed.length > 0) {
    return {
      status: "fail",
      detail: `Opened ${opened} sources again. ${removed.length} facts no longer match and were removed: ${listed(removed)}.${tail}`,
    };
  }
  if (opened === 0) return { status: "not_run", detail: `No source could be opened again.${tail}` };
  return {
    status: "pass",
    detail: `Opened ${opened} sources again: every saved fact still matches.${tail}`,
  };
}

// 4 -------------------------------------------------------------------------
async function firmsActiveAccountants(ctx: Ctx): Promise<Outcome> {
  if (!ctx.group) return NO_GROUP;
  const byFirm = await loadCurrentFacts(ctx.firmIds);
  const firms = await loadFirms(ctx.firmIds);
  const problems: string[] = [];
  let byWebsite = 0;
  let byRegister = 0;
  for (const firm of firms) {
    const facts = byFirm.get(firm.id) ?? new Map<string, FactRow>();
    if (firm.company_number !== null) {
      const shown = facts.get(FACT.chStatus);
      if (
        shown?.status === "found" &&
        (shown.value as { status?: unknown } | null)?.status !== "active"
      ) {
        problems.push(`firm ${firm.id}: not active on Companies House`);
      }
    }
    // A firm is in the list for a fact, never for a guess: its own website says it is a practice,
    // or Companies House shows it active with an accounting business code. A website that says otherwise is a fail.
    const practice = facts.get(FACT.webIsPractice);
    const websiteSays = practice?.status === "found" ? practice.value : undefined;
    const codes = facts.get(FACT.chSicCodes);
    const status = facts.get(FACT.chStatus);
    const registered =
      firm.company_number !== null &&
      status?.status === "found" &&
      (status.value as { status?: unknown } | null)?.status === "active" &&
      codes?.status === "found" &&
      Array.isArray(codes.value) &&
      codes.value.some((c) =>
        (SEARCH_SETTINGS.accountingSic as readonly string[]).includes(String(c)),
      );
    if (websiteSays === false)
      problems.push(`firm ${firm.id}: its website says it is not an accounting practice`);
    else if (websiteSays === true) byWebsite++;
    else if (registered) byRegister++;
    else problems.push(`firm ${firm.id}: nothing confirms it is an accounting firm`);
  }
  // A status that an earlier check took away (the register no longer agrees with it) is a known problem, not a gap.
  for (const ids of chunks(ctx.firmIds)) {
    const taken = must(
      await db()
        .from("fact")
        .select("firm_id")
        .in("firm_id", ids)
        .eq("key", FACT.chStatus)
        .is("superseded_at", null)
        .not("removed_at", "is", null),
    ) as { firm_id: string }[];
    for (const t of taken)
      problems.push(`firm ${t.firm_id}: its Companies House status no longer matches the register`);
  }
  if (firms.length !== ctx.firmIds.length)
    problems.push("a firm of the group is missing from the firm table");
  if (problems.length > 0) return { status: "fail", detail: listed(problems) };
  const onCh = firms.filter((f) => f.company_number !== null).length;
  return {
    status: "pass",
    detail: `Of ${firms.length} firms, ${byWebsite} have a website quote that says they are an accounting practice and ${byRegister} are known from Companies House as an active accounting firm (to confirm on the call). None of the ${onCh} on Companies House is shown as not active.`,
  };
}

// 5 -------------------------------------------------------------------------
async function sharedOfficesHaveNoEstimate(): Promise<Outcome> {
  const sharedFacts = await allRows<{ firm_id: string; value: unknown; status: string }>(
    (from, to) =>
      db()
        .from("fact")
        .select("firm_id, value, status")
        .eq("key", FACT.sharedOffice)
        .is("superseded_at", null)
        .is("removed_at", null)
        .order("id")
        .range(from, to),
  );
  const shared = sharedFacts
    .filter(
      (f) => f.status === "found" && (f.value as { shared?: unknown } | null)?.shared === true,
    )
    .map((f) => f.firm_id);
  const bad: string[] = [];
  for (const ids of chunks(shared)) {
    const rows = await allRows<{ firm_id: string; key: string }>((from, to) =>
      db()
        .from("fact")
        .select("firm_id, key")
        .in("firm_id", ids)
        .like("key", "estimate.%")
        .eq("status", "found")
        .is("superseded_at", null)
        .is("removed_at", null)
        .order("id")
        .range(from, to),
    );
    bad.push(...rows.map((r) => `${r.key} of firm ${r.firm_id}`));
  }
  if (bad.length > 0)
    return {
      status: "fail",
      detail: `Firms at a shared or virtual office have a client estimate: ${listed(bad)}`,
    };
  if (sharedFacts.length === 0)
    return { status: "not_run", detail: "No address has been checked for shared offices yet." };
  return {
    status: "pass",
    detail: `${shared.length} of ${sharedFacts.length} firms are at a shared or virtual office; none of them has a client estimate.`,
  };
}

// 6 -------------------------------------------------------------------------
function outwardCode(postcode: string): string {
  const p = postcode.trim().toUpperCase();
  if (p.includes(" ")) return p.split(/\s+/)[0];
  return p.length > 4 ? p.slice(0, -3) : p;
}

function describeHits(hits: Hit[]): string {
  return listed(hits.map((h) => `${h.kind} in ${h.file}${h.line ? ` line ${h.line}` : ""}`));
}

async function noPlaceInCode(ctx: Ctx): Promise<Outcome> {
  const files = readSourceFiles(ctx.deps.root, ["src", "scripts"]);
  if (!files)
    return {
      status: "not_run",
      detail:
        "The source files are not available where the app is running. Run the checks script from the repo.",
    };

  const runs = await allRows<{ city_key: string; city_label: string }>((from, to) =>
    db().from("search_run").select("city_key, city_label").order("id").range(from, to),
  );
  const pools = await allRows<{ city_key: string }>((from, to) =>
    db().from("pool_member").select("city_key").order("city_key").order("firm_id").range(from, to),
  );
  const allOffices = await allRows<{ firm_id: string; postcode: string }>((from, to) =>
    db().from("firm_office").select("firm_id, postcode").order("id").range(from, to),
  );
  const firms = await allRows<{
    id: string;
    name: string;
    company_number: string | null;
    google_place_id: string | null;
  }>((from, to) =>
    db()
      .from("firm")
      .select("id, name, company_number, google_place_id")
      .order("id")
      .range(from, to),
  );
  // Firms made by automated tests carry the prefix TEST: they and their offices are not real firms or places.
  const realFirms = firms.filter(
    (f) => !f.company_number?.startsWith("TEST") && !f.google_place_id?.startsWith("TEST"),
  );
  const realIds = new Set(realFirms.map((f) => f.id));
  const offices = allOffices.filter((o) => realIds.has(o.firm_id));

  const long = (v: string) => v.trim().length >= CHECK_SETTINGS.minNameChars;
  const cities = [
    ...new Set(
      [...runs.flatMap((r) => [r.city_key, r.city_label]), ...pools.map((p) => p.city_key)].map(
        (c) => c.trim().toLowerCase(),
      ),
    ),
  ].filter(long);
  const districts = [...new Set(offices.map((o) => outwardCode(o.postcode)))].filter((d) =>
    /^[A-Z]{1,2}\d/.test(d),
  );
  // A firm known only from a map listing has a stand-in label until its website gives its name; that label is not a firm name.
  const names = [...new Set(realFirms.map((f) => f.name.trim().toLowerCase()))]
    .filter(long)
    .filter((n) => n !== PLACES_ONLY_NAME.toLowerCase());

  const hits = findNames(files, [
    ...cities.map((value) => ({ kind: "a saved city name", value, caseSensitive: false })),
    ...districts.map((value) => ({
      kind: "a saved postcode district",
      value,
      caseSensitive: true,
    })),
    ...names.map((value) => ({ kind: "a saved firm name", value, caseSensitive: false })),
  ]);
  if (hits.length > 0) return { status: "fail", detail: `Found in code: ${describeHits(hits)}` };
  if (cities.length + districts.length + names.length === 0) {
    return {
      status: "not_run",
      detail:
        "Nothing is saved yet, so there is no city, postcode district or firm name to look for.",
    };
  }
  return {
    status: "pass",
    detail: `${files.length} code files searched for ${cities.length} saved city names, ${districts.length} postcode districts and ${names.length} firm names: none appears in the code.`,
  };
}

// 7 -------------------------------------------------------------------------
async function nothingCanContact(ctx: Ctx): Promise<Outcome> {
  const files = readSourceFiles(ctx.deps.root, ["src"]);
  if (!files)
    return {
      status: "not_run",
      detail:
        "The source files are not available where the app is running. Run the checks script from the repo.",
    };
  const pkgPath = path.join(ctx.deps.root, "package.json");
  const hits = findContactCode(files, existsSync(pkgPath) ? readFileSync(pkgPath, "utf8") : null);
  if (hits.length > 0) return { status: "fail", detail: `Found: ${describeHits(hits)}` };
  return {
    status: "pass",
    detail: `${files.length} code files and the list of installed libraries searched: no phone, mail or message link and no mail or message library.`,
  };
}

// 8 -------------------------------------------------------------------------
async function noDoubleContact(): Promise<Outcome> {
  const members = await allRows<{ firm_id: string; group_id: string }>((from, to) =>
    db()
      .from("group_member")
      .select("firm_id, group_id, firm_group!inner(is_demo)")
      .eq("firm_group.is_demo", false)
      .order("group_id")
      .order("firm_id")
      .range(from, to),
  );
  const count = new Map<string, number>();
  for (const m of members) count.set(m.firm_id, (count.get(m.firm_id) ?? 0) + 1);
  const twice = [...count.entries()]
    .filter(([, n]) => n > 1)
    .map(([id, n]) => `firm ${id} is in ${n} groups`);

  const firmIds = [...count.keys()];
  const blocked = await allRows<{
    company_number: string | null;
    google_place_id: string | null;
    website_domain: string | null;
  }>((from, to) =>
    db()
      .from("do_not_contact")
      .select("company_number, google_place_id, website_domain")
      .order("id")
      .range(from, to),
  );
  const callable: string[] = [];
  if (blocked.length > 0 && firmIds.length > 0) {
    const firms = await loadFirms(firmIds);
    const statuses = new Map<string, string>();
    for (const ids of chunks(firmIds)) {
      const rows = must(
        await db().from("firm_status").select("firm_id, status").in("firm_id", ids),
      ) as { firm_id: string; status: string }[];
      for (const r of rows) statuses.set(r.firm_id, r.status);
    }
    for (const f of firms) {
      const isBlocked = blocked.some(
        (b) =>
          (b.company_number !== null && b.company_number === f.company_number) ||
          (b.google_place_id !== null && b.google_place_id === f.google_place_id) ||
          (b.website_domain !== null && b.website_domain === f.website_domain),
      );
      const status = statuses.get(f.id) ?? "new";
      if (isBlocked && ["new", "no_answer", "call_back"].includes(status))
        callable.push(`firm ${f.id} is do-not-contact but still has status "${status}"`);
    }
  }
  const problems = [...twice, ...callable];
  if (problems.length > 0) return { status: "fail", detail: listed(problems) };
  return {
    status: "pass",
    detail: `${members.length} places in real groups: no firm appears twice, and none of the ${blocked.length} do-not-contact entries can be called.`,
  };
}

type ListCall = { id: string; firm_id: string; is_simulated: boolean };

/** Every call of the firms in this list, whoever started it. */
async function callsOfList(firmIds: string[]): Promise<ListCall[]> {
  const calls: ListCall[] = [];
  for (const ids of chunks(firmIds))
    calls.push(
      ...(must(
        await db().from("sales_call").select("id, firm_id, is_simulated").in("firm_id", ids),
      ) as ListCall[]),
    );
  return calls;
}

// 9 -------------------------------------------------------------------------
/**
 * The tool contacts nobody, so every call it saves must be marked as simulated, and so must
 * everything that follows from one: the firm's status, the transcript and the doubts found in it.
 * A call saved as real, or a simulated call whose status reads as a real one, fails this check.
 */
async function callsAreMarkedSimulated(ctx: Ctx): Promise<Outcome> {
  if (!ctx.group) return NO_GROUP;
  callsAreSimulated();
  const calls = await callsOfList(ctx.firmIds);
  if (calls.length === 0)
    return { status: "not_run", detail: "No call has been started for a firm of this list yet." };
  const problems = calls
    .filter((c) => !c.is_simulated)
    .map((c) => `call ${c.id} of firm ${c.firm_id} is saved as a real call`);
  const called = [...new Set(calls.map((c) => c.firm_id))];
  const callIds = calls.map((c) => c.id);
  let statuses = 0;
  for (const ids of chunks(called)) {
    const rows = must(
      await db()
        .from("firm_status")
        .select("firm_id, status, status_is_simulated")
        .in("firm_id", ids)
        .neq("status", "new"),
    ) as { firm_id: string; status: string; status_is_simulated: boolean }[];
    statuses += rows.length;
    for (const row of rows)
      if (!row.status_is_simulated)
        problems.push(
          `the status "${row.status}" of firm ${row.firm_id} is not marked as simulated`,
        );
  }
  let transcripts = 0;
  let doubts = 0;
  for (const ids of chunks(callIds)) {
    const t = must(
      await db().from("call_transcript").select("call_id, is_simulated").in("call_id", ids),
    ) as { call_id: string; is_simulated: boolean }[];
    const d = must(
      await db().from("call_doubt").select("id, call_id, is_simulated").in("call_id", ids),
    ) as { id: string; call_id: string; is_simulated: boolean }[];
    transcripts += t.length;
    doubts += d.length;
    for (const row of t)
      if (!row.is_simulated)
        problems.push(`the transcript of call ${row.call_id} is not marked as simulated`);
    for (const row of d)
      if (!row.is_simulated)
        problems.push(`a doubt of call ${row.call_id} is not marked as simulated`);
  }
  if (problems.length > 0) return { status: "fail", detail: listed(problems) };
  return {
    status: "pass",
    detail: `${calls.length} calls to firms of this list: every one is saved as simulated, and so are the ${statuses} statuses, ${transcripts} transcripts and ${doubts} doubts that came from them.`,
  };
}

// 10 ------------------------------------------------------------------------
/**
 * A transcript is delivered with an id. The database keeps one row per delivery id and one
 * transcript per call, so a second delivery of the same transcript is answered and not processed.
 * This check reads what was saved for the calls of this list and fails when a call has two stored
 * deliveries, a stored delivery and its transcript do not belong together, or a doubt was saved twice.
 */
async function transcriptsProcessedOnce(ctx: Ctx): Promise<Outcome> {
  if (!ctx.group) return NO_GROUP;
  const callIds = (await callsOfList(ctx.firmIds)).map((c) => c.id);
  type Event = { event_id: string; call_id: string; outcome: string };
  type Transcript = { call_id: string; event_id: string };
  type Doubt = { call_id: string; line_index: number | null; doubt_type: string };
  const events: Event[] = [];
  const transcripts: Transcript[] = [];
  const doubts: Doubt[] = [];
  for (const ids of chunks(callIds)) {
    events.push(
      ...(must(
        await db().from("transcript_event").select("event_id, call_id, outcome").in("call_id", ids),
      ) as Event[]),
    );
    transcripts.push(
      ...(must(
        await db().from("call_transcript").select("call_id, event_id").in("call_id", ids),
      ) as Transcript[]),
    );
    doubts.push(
      ...(must(
        await db().from("call_doubt").select("call_id, line_index, doubt_type").in("call_id", ids),
      ) as Doubt[]),
    );
  }
  if (events.length === 0 && transcripts.length === 0)
    return {
      status: "not_run",
      detail: "No transcript has been delivered for a call of this list yet.",
    };
  const problems: string[] = [];
  const stored = events.filter((e) => e.outcome === "stored");
  const storedPerCall = new Map<string, number>();
  for (const e of stored) storedPerCall.set(e.call_id, (storedPerCall.get(e.call_id) ?? 0) + 1);
  for (const [callId, n] of storedPerCall)
    if (n > 1) problems.push(`call ${callId} has ${n} stored deliveries`);
  const byCall = new Map(transcripts.map((t) => [t.call_id, t.event_id]));
  for (const e of stored)
    if (byCall.get(e.call_id) !== e.event_id)
      problems.push(`the stored delivery ${e.event_id} is not the transcript of call ${e.call_id}`);
  for (const t of transcripts)
    if (!stored.some((e) => e.event_id === t.event_id))
      problems.push(`the transcript of call ${t.call_id} has no stored delivery`);
  const seen = new Set<string>();
  for (const d of doubts) {
    if (d.line_index === null) continue;
    const key = `${d.call_id} ${d.line_index} ${d.doubt_type}`;
    if (seen.has(key))
      problems.push(
        `call ${d.call_id} has the doubt "${d.doubt_type}" of line ${d.line_index} twice`,
      );
    seen.add(key);
  }
  if (problems.length > 0) return { status: "fail", detail: listed(problems) };
  return {
    status: "pass",
    detail: `${transcripts.length} transcripts for calls of this list, each stored from exactly one delivery; ${events.length - stored.length} other deliveries were rejected with a reason; none of the ${doubts.length} doubts was saved twice. A delivery id is kept once, so the same transcript sent again is answered and not processed.`,
  };
}

// 11 ------------------------------------------------------------------------
/** Analyses and suggestion checks run in the background. This is how a stuck worker is seen. It is about the whole tool, not one city. */
async function backgroundWorkOnTime(): Promise<Outcome> {
  const age = await backgroundWorkAge();
  const aside =
    age.setAside > 0
      ? ` ${age.setAside} ${age.setAside === 1 ? "analysis was" : "analyses were"} set aside after ${LEARNING_SETTINGS.analysisMaxAttempts} failed attempts; Retry on the call's page asks for ${age.setAside === 1 ? "it" : "one"} again.`
      : "";
  if (age.oldestSeconds === null) return { status: "pass", detail: `Nothing is waiting.${aside}` };
  const waited = `The oldest item, ${age.oldestKind === "suggest" ? "a check for suggestions" : "the analysis of a transcript"}, has waited ${waitedText(age.oldestSeconds)}; ${age.waiting} waiting in all.`;
  return { status: isLate(age) ? "fail" : "pass", detail: `${waited}${aside}` };
}

/** Same as `runChecks`, with the network and the repo folder replaceable. Tests use this. */
export async function runChecksWith(cityKey: string, deps: CheckDeps = {}): Promise<CheckResult[]> {
  const group = await currentGroup(cityKey);
  const ctx: Ctx = {
    cityKey,
    group,
    firmIds: group ? group.members.map((m) => m.firmId) : [],
    deps: {
      fetchImpl: deps.fetchImpl ?? fetch,
      root: deps.root ?? process.cwd(),
      companiesHouseKey:
        deps.companiesHouseKey !== undefined
          ? deps.companiesHouseKey
          : process.env.COMPANIES_HOUSE_API_KEY?.trim() || null,
    },
  };
  // The order matters: facts removed by 2 and 3 are seen by 4.
  const checks: { id: string; title: string; run: () => Promise<Outcome> }[] = [
    {
      id: "facts_have_sources",
      title: 'Every fact has a source and a date, and every estimate says "estimate"',
      run: () => factsHaveSources(ctx),
    },
    {
      id: "quotes_in_saved_pages",
      title: "Every website quote is an exact piece of the page we saved",
      run: () => quotesInSavedPages(ctx),
    },
    {
      id: "sources_reopened",
      title: "Every source is opened again and compared with the fact shown",
      run: () => sourcesReopened(ctx),
    },
    {
      id: "firms_active_accountants",
      title:
        "Every firm in the list is known to be an accounting firm, and none is shown as closed",
      run: () => firmsActiveAccountants(ctx),
    },
    {
      id: "shared_offices",
      title: "Shared and virtual offices are left out of client estimates",
      run: () => sharedOfficesHaveNoEstimate(),
    },
    {
      id: "no_place_in_code",
      title: "No city, postcode district or firm name is written in the code",
      run: () => noPlaceInCode(ctx),
    },
    {
      id: "no_phone_or_email",
      title: "Nothing in the app can phone, email or message anyone",
      run: () => nothingCanContact(ctx),
    },
    {
      id: "no_double_contact",
      title: "No firm is in two groups, and no do-not-contact firm can be called",
      run: () => noDoubleContact(),
    },
    {
      id: "simulated_call_label",
      title: "Every call is saved as simulated, with its status, transcript and doubts",
      run: () => callsAreMarkedSimulated(ctx),
    },
    {
      id: "transcript_once",
      title: "The same transcript sent twice is processed once",
      run: () => transcriptsProcessedOnce(ctx),
    },
    {
      id: "background_work_waiting",
      title: `No background work has been waiting for more than ${waitedText(LEARNING_SETTINGS.backgroundWorkLimitSeconds)}`,
      run: () => backgroundWorkOnTime(),
    },
  ];
  const results: CheckResult[] = [];
  for (const check of checks) {
    let outcome: Outcome;
    try {
      outcome = await check.run();
    } catch (e) {
      outcome = {
        status: "not_run",
        detail: `This check could not finish: ${e instanceof Error ? e.message : "unknown error"}`,
      };
    }
    results.push({ id: check.id, title: check.title, ...outcome, ranAt: new Date().toISOString() });
  }
  return results;
}

/** Runs every check for real against the database and the code, and reports what it found. */
export const runChecks: RunChecks = (cityKey) => runChecksWith(cityKey);
