/** The steps of a city search, in order. Each one continues from its saved cursor. */
import { createHash } from "node:crypto";
import { db, must } from "@/lib/db";
import { FACT } from "@/lib/facts";
import { chunks } from "@/lib/pick/data";
import {
  activeOfficers,
  activeOwners,
  allCompaniesAt,
  companiesAtPostcodeUrl,
  companiesHouseKey,
  companyByNumber,
  lastAccountsType,
  officersUrl,
  ownersUrl,
  searchCompanies,
  type ChCompany,
} from "@/lib/sources/companies-house";
import {
  freshPlace,
  googleCalls,
  googlePlacesKey,
  searchAccountants,
  searchByName,
  type PlaceResult,
} from "@/lib/sources/google-places";
import { postcodesInCity, resolveCity } from "@/lib/sources/postcodes";
import { readPageText } from "@/lib/sources/site";
import { webSearch, webSearchCalls, webSearchKey } from "@/lib/sources/web-search";
import { addressKey, normaliseName, normalisePostcode } from "./address";
import { companyNameOnPage, companyNumbersOnPage } from "./company-number";
import { estimateClients, type ClientEstimate, type CompanyAtAddress } from "./clients";
import { Fatal, type Ctx, type Step } from "./engine";
import { companyNumbersIn, decideMatch, matchSignals } from "./match";
import { practicePlaceId, practicesAmong, siblingsOf } from "./practice";
import { SEARCH_SETTINGS as S } from "./settings";
import {
  hostCarriesName,
  hostOf,
  ownSiteCandidates,
  proofLinks,
  proveSite,
  rankCandidates,
  type Proof,
  type ProofPage,
  type SiteCandidate,
} from "./web-find";
import {
  addToPool,
  currentFacts,
  firmsReadSince,
  firmsWithFreshFact,
  firmsWithPages,
  legalForm,
  peopleByCompanyNumber,
  PLACES_ONLY_NAME,
  poolFirms,
  saveCompanies,
  saveFacts,
  topByClientsInSectors,
  WEB_COMPANY_NUMBER,
  type FactInput,
  type PoolFirm,
  type RunRef,
} from "./store";

const now = () => new Date().toISOString();
/** Moves the count of Google requests made so far into the saved progress. */
function tally(ctx: Ctx): void {
  const g = (ctx.p.google ??= { textSearch: 0, details: 0 });
  g.textSearch += googleCalls.textSearch;
  g.details += googleCalls.details;
  googleCalls.textSearch = googleCalls.details = 0;
}
/** Facts and website readings newer than this are still good: a repeat search does not fetch them again. */
const freshSince = () => new Date(Date.now() - S.recheckAfterDays * 86_400_000).toISOString();

// ---- 1. keys and city ------------------------------------------------------
const start: Step = async (ctx) => {
  if (!companiesHouseKey()) {
    throw new Fatal(
      "The Companies House API key is missing (COMPANIES_HOUSE_API_KEY), so the search cannot run.",
    );
  }
  if (!googlePlacesKey() && !ctx.run.missing_sources.includes("google_places")) {
    await ctx.update({ missing_sources: [...ctx.run.missing_sources, "google_places"] });
  }
  const city = await resolveCity(ctx.run.city_label, ctx.deadline, S.cityMarginMeters);
  if (!city)
    throw new Fatal(
      `"${ctx.run.city_label}" was not found as a UK place name. Check the spelling.`,
    );
  ctx.p.city = city;
  ctx.p.text = `Found ${city.name} (${city.type}${city.county ? `, ${city.county}` : ""}) with ${city.outcodes.length} postcode districts`;
  return "next";
};

// ---- 2. Companies House: every active accounting firm in the city ------------
/** The word alone also returns nearby towns, and misses addresses written without it: so we also ask per district, and check every postcode. */
const companiesHouse: Step = async (ctx) => {
  const city = ctx.p.city!;
  const terms = [city.name, ...city.outcodes];
  const sics = S.accountingSic;
  const c = (ctx.p.ch ??= { term: 0, sic: 0, start: 0, read: 0, inCity: 0, outside: 0 });
  while (c.term < terms.length) {
    if (ctx.outOfTime()) return "more";
    const fetchedAt = now();
    const page = await searchCompanies(
      { location: terms[c.term], sic: sics[c.sic], start: c.start, size: S.chPageSize },
      ctx.deadline,
    );
    const withPostcode = page.items.map((item) => ({
      item,
      postcode: normalisePostcode(item.registered_office_address?.postal_code),
    }));
    const inside = await postcodesInCity(
      withPostcode.flatMap((x) => (x.postcode ? [x.postcode] : [])),
      city.box,
    );
    const keep = withPostcode
      .filter((x) => x.postcode && inside.has(x.postcode) && x.item.company_status === "active")
      .map((x) => x.item);
    await saveCompanies(ctx.run, keep, fetchedAt);

    c.read += page.items.length;
    c.inCity += keep.length;
    c.outside += page.items.length - keep.length;
    c.start += page.items.length;
    if (page.items.length < S.chPageSize || c.start >= page.hits) {
      c.start = 0;
      if (++c.sic >= sics.length) {
        c.sic = 0;
        c.term++;
      }
    }
    await ctx.save(
      `Reading Companies House: search ${Math.min(c.term + 1, terms.length)} of ${terms.length}, ${c.outside} results outside ${city.name} left out`,
    );
  }
  return "next";
};

// ---- 3. Directors, partners and owners --------------------------------------
async function savePeople(firmId: string, number: string, deadline: number): Promise<void> {
  const fetchedAt = now();
  const officers = await activeOfficers(number, deadline);
  const owners = await activeOwners(number, deadline);
  const base = { firm_id: firmId, source: "companies_house" as const, fetched_at: fetchedAt };
  await saveFacts([
    {
      ...base,
      key: FACT.chOfficers,
      source_url: officersUrl(number),
      status: officers ? "found" : "not_found",
      value: officers,
    },
    {
      ...base,
      key: FACT.chOwners,
      source_url: ownersUrl(number),
      status: owners ? "found" : "not_found",
      value: owners,
    },
  ]);
}

const people: Step = async (ctx) => {
  const all = (await poolFirms(ctx.run)).filter((f) => f.company_number);
  const fresh = await firmsWithFreshFact(
    all.map((f) => f.id),
    FACT.chOwners,
    freshSince(),
  );
  const firms = all.filter((f) => !fresh.has(f.id));
  const s = (ctx.p.people ??= { after: null, done: 0 });
  for (const firm of firms) {
    if (s.after && firm.id <= s.after) continue;
    if (ctx.outOfTime()) return "more";
    await savePeople(firm.id, firm.company_number!, ctx.deadline);
    s.after = firm.id;
    s.done++;
    await ctx.save(
      `Reading directors and owners: ${s.done} firms read, ${fresh.size} already up to date`,
    );
  }
  return "next";
};

// ---- 4. Client estimate ------------------------------------------------------
type Here = { fetchedAt: string; companies: (CompanyAtAddress & { key: string | null })[] };

/** Every active company registered at this postcode, with its address key. */
async function companiesAtPostcode(postcode: string, deadline: number): Promise<Here> {
  const fetchedAt = now();
  const all = await allCompaniesAt(postcode, deadline);
  return {
    fetchedAt,
    companies: all
      .filter(
        (c) =>
          c.company_status === "active" &&
          normalisePostcode(c.registered_office_address?.postal_code) === postcode,
      )
      .map((c) => ({
        number: c.company_number,
        name: c.company_name,
        sicCodes: c.sic_codes ?? [],
        key: addressKey(c.registered_office_address),
      })),
  };
}

const isAccounting = (c: CompanyAtAddress) =>
  c.sicCodes.some((x) => (S.accountingSic as readonly string[]).includes(x));

function estimateFor(
  firm: PoolFirm,
  here: Here,
  peopleOf: Map<string, string[]>,
  dormant?: Set<string>,
): ClientEstimate | null {
  if (!firm.company_number || !firm.address_key || firm.address_key.endsWith("|")) return null;
  const others = here.companies.filter((c) => c.key === firm.address_key);
  return estimateClients(
    {
      number: firm.company_number,
      name: firm.name,
      people: peopleOf.get(firm.company_number) ?? [],
    },
    others,
    peopleOf,
    dormant,
  );
}

/** The three facts that come out of one estimate. `dormantCheck` says how dormant companies were left out. */
export function estimateFacts(
  firmId: string,
  postcode: string,
  est: ClientEstimate | null,
  fetchedAt: string,
  dormantCheck: "sic_code" | "accounts_type",
): FactInput[] {
  const base = {
    firm_id: firmId,
    source: "companies_house" as const,
    source_url: companiesAtPostcodeUrl(postcode),
    fetched_at: fetchedAt,
  };
  const none = (key: FactInput["key"]): FactInput => ({
    ...base,
    key,
    status: "not_found",
    value: null,
    is_estimate: true,
  });
  if (!est)
    return [
      { ...base, key: FACT.sharedOffice, status: "not_found", value: null },
      none(FACT.estClients),
      none(FACT.estClientsInSectors),
    ];
  const shared: FactInput = {
    ...base,
    key: FACT.sharedOffice,
    status: "found",
    value: {
      shared: est.shared,
      companiesAtAddress: est.companiesAtAddress,
      otherAccountingFirms: est.otherAccountingFirms,
      ...(est.shared ? { reason: est.reason } : {}),
    },
  };
  // A shared office or an address with no other company: no estimate, never a zero that looks like a fact.
  if (est.shared || est.total === 0)
    return [shared, none(FACT.estClients), none(FACT.estClientsInSectors)];
  return [
    shared,
    { ...base, key: FACT.estClients, status: "found", value: est.total, is_estimate: true },
    {
      ...base,
      key: FACT.estClientsInSectors,
      status: "found",
      value: { ...est.inSectors, dormantCheck },
      is_estimate: true,
    },
  ];
}

/** Counts the companies at one firm's registered address and saves the shared-office flag and the estimate. */
async function saveEstimate(firm: PoolFirm, deadline: number): Promise<void> {
  if (!firm.company_number || !firm.postcode) return;
  const here = await companiesAtPostcode(firm.postcode, deadline);
  const peopleOf = await peopleByCompanyNumber([
    ...here.companies.filter(isAccounting).map((c) => c.number),
    firm.company_number,
  ]);
  await saveFacts(
    estimateFacts(
      firm.id,
      firm.postcode,
      estimateFor(firm, here, peopleOf),
      here.fetchedAt,
      "sic_code",
    ),
  );
}

const clients: Step = async (ctx) => {
  const all = (await poolFirms(ctx.run)).filter((f) => f.company_number && f.postcode);
  const fresh = await firmsWithFreshFact(
    all.map((f) => f.id),
    FACT.sharedOffice,
    freshSince(),
  );
  const firms = all.filter((f) => !fresh.has(f.id));
  const byPostcode = new Map<string, PoolFirm[]>();
  for (const f of firms) byPostcode.set(f.postcode!, [...(byPostcode.get(f.postcode!) ?? []), f]);
  const postcodes = [...byPostcode.keys()].sort();
  const s = (ctx.p.clients ??= { after: null, done: 0, total: postcodes.length });
  s.total = postcodes.length;
  for (const postcode of postcodes) {
    if (s.after && postcode <= s.after) continue;
    if (ctx.outOfTime()) return "more";
    const here = await companiesAtPostcode(postcode, ctx.deadline);
    const at = byPostcode.get(postcode)!;
    const peopleOf = await peopleByCompanyNumber([
      ...here.companies.filter(isAccounting).map((c) => c.number),
      ...at.map((f) => f.company_number!),
    ]);
    await saveFacts(
      at.flatMap((f) =>
        estimateFacts(f.id, postcode, estimateFor(f, here, peopleOf), here.fetchedAt, "sic_code"),
      ),
    );
    s.after = postcode;
    s.done++;
    await ctx.save(`Counting companies at the firms' addresses: ${s.done} of ${s.total} postcodes`);
  }
  return "next";
};

// ---- 5. Dormant clients by accounts type, for the firms at the top -----------
const dormantCheck: Step = async (ctx) => {
  const firms = await poolFirms(ctx.run);
  const firmOf = new Map(firms.map((f) => [f.id, f]));
  const s = (ctx.p.dormant ??= { firms: null, i: 0, offset: 0, found: [], checked: 0 });
  if (!s.firms) {
    s.firms = (await topByClientsInSectors(firms.map((f) => f.id))).slice(
      0,
      S.dormantCheckTopFirms,
    );
    await ctx.save();
  }
  // A fresh estimate that was already checked by accounts type is kept as it is.
  const alreadyChecked = new Set(
    (await currentFacts(s.firms, [FACT.estClientsInSectors]))
      .filter(
        (f) =>
          (f.value as { dormantCheck?: string } | null)?.dormantCheck === "accounts_type" &&
          Date.parse(f.fetched_at) >= Date.parse(freshSince()),
      )
      .map((f) => f.firm_id),
  );
  while (s.i < s.firms.length) {
    if (ctx.outOfTime()) return "more";
    const firm = alreadyChecked.has(s.firms[s.i]) ? undefined : firmOf.get(s.firms[s.i]);
    const here = firm?.postcode ? await companiesAtPostcode(firm.postcode, ctx.deadline) : null;
    const peopleOf = here
      ? await peopleByCompanyNumber([
          ...here.companies.filter(isAccounting).map((c) => c.number),
          firm!.company_number!,
        ])
      : new Map();
    const first = firm && here ? estimateFor(firm, here, peopleOf) : null;
    if (firm && here && first && !first.shared) {
      const list = [...first.clients].sort((a, b) => a.number.localeCompare(b.number));
      while (s.offset < list.length) {
        if ((await lastAccountsType(list[s.offset].number, ctx.deadline)) === "dormant")
          s.found.push(list[s.offset].number);
        s.offset++;
        s.checked++;
        if (s.offset % 10 === 0)
          await ctx.save(`Checking for dormant companies: firm ${s.i + 1} of ${s.firms.length}`);
        if (s.offset < list.length && ctx.outOfTime()) return "more";
      }
      await saveFacts(
        estimateFacts(
          firm.id,
          firm.postcode!,
          estimateFor(firm, here, peopleOf, new Set(s.found)),
          here.fetchedAt,
          "accounts_type",
        ),
      );
    }
    s.i++;
    s.offset = 0;
    s.found = [];
    await ctx.save(`Checking for dormant companies: ${s.i} of ${s.firms.length} firms`);
  }
  return "next";
};

// ---- 6. Google Places: second source, and where a firm's website is learned --
type Candidate = {
  id: string;
  name: string;
  company_number: string;
  google_place_id: string | null;
  website_domain: string | null;
  postcode: string | null;
};

async function candidatesFor(place: PlaceResult): Promise<Candidate[]> {
  const offices = must(
    await db()
      .from("firm_office")
      .select("firm_id")
      .eq("postcode", place.postcode!)
      .eq("source", "companies_house"),
  ) as { firm_id: string }[];
  const atPostcode = new Set(offices.map((o) => o.firm_id));
  const sameSite = place.domain
    ? (
        must(await db().from("firm").select("id").eq("website_domain", place.domain)) as {
          id: string;
        }[]
      ).map((f) => f.id)
    : [];
  const ids = [...new Set([...atPostcode, ...sameSite])].slice(0, 300);
  if (!ids.length) return [];
  const firms = must(
    await db()
      .from("firm")
      .select("id, name, company_number, google_place_id, website_domain")
      .in("id", ids)
      .not("company_number", "is", null),
  ) as Omit<Candidate, "postcode">[];
  return firms.map((f) => ({ ...f, postcode: atPostcode.has(f.id) ? place.postcode : null }));
}

async function savePlace(ctx: Ctx, place: PlaceResult): Promise<void> {
  const s = ctx.p.places!;
  const hasSite = (firmId: string) => {
    if (place.domain && !s.withWebsite.includes(firmId)) s.withWebsite.push(firmId);
  };
  s.seen++;

  // Same place ID: surely the same firm.
  const known = must(await db().from("firm").select("id").eq("google_place_id", place.placeId)) as {
    id: string;
  }[];
  if (known.length) {
    await addToPool(ctx.run, [known[0].id]);
    return hasSite(known[0].id);
  }

  const candidates = await candidatesFor(place);
  // A UK company must show its number on its website. Found there = same company number.
  const onSite =
    place.websiteUrl && place.domain && candidates.length
      ? companyNumbersIn(
          await readPageText(place.websiteUrl),
          candidates.map((c) => c.company_number),
        )
      : [];
  const judged = candidates.map((c) => {
    const signals = matchSignals(
      {
        companyNumber: onSite.includes(c.company_number) ? c.company_number : null,
        domain: place.domain,
        phone: place.phone,
        name: place.name,
        postcode: place.postcode,
      },
      {
        companyNumber: c.company_number,
        domain: c.website_domain,
        name: c.name,
        postcode: c.postcode,
      },
    );
    return { c, signals, verdict: decideMatch(signals) };
  });

  let sure = judged.filter((j) => j.verdict === "merge");
  if (sure.length > 1) {
    // Several companies of ONE practice fit the listing: it goes to the one with the largest client estimate.
    const ids = sure.map((j) => j.c.id);
    const practice = (await practicesAmong(ids)).get(ids[0]) ?? [];
    if (ids.every((id) => practice.includes(id))) {
      const holder = sure.find((j) => j.c.google_place_id);
      const best = (await topByClientsInSectors(ids))[0] ?? [...ids].sort()[0];
      // One of them already has a listing of its own: the practice is known, nothing to add.
      if (holder) return hasSite(holder.c.id);
      sure = sure.filter((j) => j.c.id === best);
    }
  }
  if (sure.length === 1 && !sure[0].c.google_place_id) {
    const merged = must(
      await db()
        .from("firm")
        .update({ google_place_id: place.placeId })
        .eq("id", sure[0].c.id)
        .is("google_place_id", null)
        .select("id"),
    ) as { id: string }[];
    if (merged.length) {
      await addToPool(ctx.run, [merged[0].id]);
      s.merged++;
      return hasSite(merged[0].id);
    }
  }

  // Not surely a firm we know: its own record, known only by the place ID. It may be a sole trader.
  const [firm] = must(
    await db()
      .from("firm")
      .upsert(
        { name: PLACES_ONLY_NAME, google_place_id: place.placeId },
        { onConflict: "google_place_id" },
      )
      .select("id"),
  ) as { id: string }[];
  // Only the area is kept, and it is the city the person typed, not Google's address.
  must(
    await db()
      .from("firm_office")
      .upsert(
        {
          firm_id: firm.id,
          postcode: "",
          address_key: `area:${ctx.run.city_key}`,
          area: ctx.run.city_label,
          source: "google_places",
        },
        { onConflict: "firm_id,address_key" },
      ),
  );
  await addToPool(ctx.run, [firm.id]);
  s.added++;
  hasSite(firm.id);

  // Anything in common with a known firm: a person decides whether they are the same.
  const links = judged
    .filter((j) => j.verdict !== "none")
    .map((j) => {
      const [firm_a, firm_b] = [firm.id, j.c.id].sort();
      return { firm_a, firm_b, matched_on: j.signals };
    });
  if (links.length) {
    must(
      await db()
        .from("firm_link")
        .upsert(links, { onConflict: "firm_a,firm_b", ignoreDuplicates: true }),
    );
    s.possible += links.length;
  }
}

const places: Step = async (ctx) => {
  if (!googlePlacesKey()) {
    ctx.p.text =
      "Google Places skipped: its key is missing. Firms without a limited company and all websites are missing.";
    return "next";
  }
  const city = ctx.p.city!;
  if (!ctx.p.places) {
    // The same area was searched on Google a short time ago: use that answer again instead of paying twice.
    const earlier = must(
      await db()
        .from("search_run")
        .select("id, city_key, city_label, progress")
        .eq("city_key", ctx.run.city_key)
        .eq("status", "done")
        .gte("finished_at", freshSince())
        .order("finished_at", { ascending: false })
        .limit(5),
    ) as (RunRef & { progress: Ctx["p"] })[];
    const sameBox = (b?: typeof city.box) =>
      !!b &&
      b.minE === city.box.minE &&
      b.minN === city.box.minN &&
      b.maxE === city.box.maxE &&
      b.maxN === city.box.maxN;
    const same = earlier.find((r) => r.progress?.places && sameBox(r.progress.city?.box));
    if (same) {
      // The firms that search knew from Google stay in the pool of this search.
      const listed = (await poolFirms(same)).filter((f) => f.google_place_id).map((f) => f.id);
      await addToPool(ctx.run, listed);
      ctx.p.places = { ...same.progress.places!, reused: true };
      ctx.p.text = `Google Places was searched for this area in the last ${S.recheckAfterDays} days: not searched again.`;
      return "next";
    }
  }
  const queries = [
    `accountant ${city.name}`,
    ...city.outcodes.map((o) => `accountant ${o} ${city.name}`),
  ].slice(0, S.places.maxQueries);
  const s = (ctx.p.places ??= {
    q: 0,
    page: 0,
    token: null,
    seen: 0,
    merged: 0,
    possible: 0,
    added: 0,
    withWebsite: [],
  });
  while (s.q < queries.length) {
    if (ctx.outOfTime()) return "more";
    const res = await searchAccountants(queries[s.q], s.token, ctx.deadline);
    const usable = res.places.filter((p) => p.operating && p.postcode);
    const inside = await postcodesInCity(
      usable.map((p) => p.postcode!),
      city.box,
    );
    for (const place of usable) if (inside.has(place.postcode!)) await savePlace(ctx, place);
    s.page++;
    s.token = res.nextPageToken;
    if (!s.token || s.page >= S.places.pagesPerQuery) {
      s.q++;
      s.page = 0;
      s.token = null;
    }
    tally(ctx);
    await ctx.save(
      `Reading Google Places: search ${Math.min(s.q + 1, queries.length)} of ${queries.length}`,
    );
  }
  return "next";
};

// ---- 6b. Find the website of Companies House firms by web search ----------------
export const withoutLegalEnding = (name: string) =>
  name
    .replace(/\b(LIMITED|LTD|LLP|PLC)\b\.?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The site said no to automated readers: its robots.txt disallows the page, or it answered with a
 * challenge (401, 403, 406, 429). Only this may be kept as "refuses automated readers".
 * NOT a refusal, but "not found this time", to be tried again by a later search: a site that does
 * not answer (network error, timeout), a server error (5xx), and a robots.txt that could not be
 * fetched (the reader then reads nothing, yet the site has said nothing).
 */
const REFUSED = /robots\.txt does not allow|answered with status (401|403|406|429)(?!\d)/;

/**
 * Reads a candidate website for the proof, with the website reader's own tools (same user agent, robots.txt,
 * size and time limits): the home page, then the contact, legal and about pages. Nothing is saved here.
 */
export async function readCandidate(
  site: SiteCandidate,
): Promise<{ pages: ProofPage[]; refused: boolean }> {
  try {
    const { fetchPageText } = await import("@/lib/extract/fetch-pages");
    const { extractLinks } = await import("@/lib/extract/text");
    const robots = new Map();
    const home = await fetchPageText(site.startUrl, site.domain, fetch, robots);
    if (!home.ok) return { pages: [], refused: REFUSED.test(home.reason) };
    const pages: ProofPage[] = home.text ? [{ url: home.url, text: home.text }] : [];
    const links = [...extractLinks(home.html), ...site.pages.map((href) => ({ href, text: "" }))];
    for (const url of proofLinks(home.url, links, site.domain, S.findWebsites.proofPages)) {
      const page = await fetchPageText(url, site.domain, fetch, robots);
      if (page.ok && page.text && !pages.some((p) => p.url === page.url || p.text === page.text))
        pages.push({ url: page.url, text: page.text });
    }
    return { pages, refused: false };
  } catch {
    return { pages: [], refused: false };
  }
}

type Found = { site: SiteCandidate; pages: ProofPage[]; proof: Proof };
/** `unread`: a search result that carries the firm's name in its address and refused to be read. */
type Looked = { found: Found | null; unread: SiteCandidate | null };

/**
 * The website of the map listing of the firm or of its practice, asked from Google now. It is only a
 * candidate to read and prove, like a search result; Google's value is never saved.
 */
async function listingCandidate(firmId: string): Promise<SiteCandidate[]> {
  if (!googlePlacesKey()) return [];
  const placeId = await practicePlaceId(firmId);
  const place = placeId ? await freshPlace(placeId).catch(() => null) : null;
  return place?.websiteUrl ? ownSiteCandidates([place.websiteUrl], S.notOwnSite, 1) : [];
}

/** Looks for one firm's website and returns the first one that proves to be its own. Pages of every other site are dropped. */
async function findSiteOf(ctx: Ctx, firm: PoolFirm & { company_number: string }): Promise<Looked> {
  const s = ctx.p.find!;
  const name = withoutLegalEnding(firm.name);
  const tried = new Set<string>();
  const refusedSites = new Set<string>();
  let unread: SiteCandidate | null = null;
  const check = async (sites: SiteCandidate[], fromSearch: boolean): Promise<Found | null> => {
    // Only an address the web search gave may be remembered; one learned from Google may not be stored.
    // (A site the listing pointed to and the search then returns as well is a search result too.)
    const carriesName = (c: SiteCandidate) =>
      hostCarriesName(c.domain, firm.name, [ctx.run.city_label]);
    if (fromSearch)
      unread ??= sites.find((c) => refusedSites.has(c.domain) && carriesName(c)) ?? null;
    for (const site of sites
      .filter((c) => !tried.has(c.domain))
      .slice(0, S.findWebsites.maxSites)) {
      tried.add(site.domain);
      const { pages, refused } = await readCandidate(site);
      s.sitesRead++;
      if (!pages.length) s.unreadable = (s.unreadable ?? 0) + 1;
      if (refused) refusedSites.add(site.domain);
      if (refused && fromSearch && !unread && carriesName(site)) unread = site;
      const proof = proveSite(pages, firm, [ctx.run.city_label]);
      if (proof) return { site, pages, proof };
    }
    return null;
  };
  const listed = await check(await listingCandidate(firm.id), false);
  if (listed) {
    s.viaListing = (s.viaListing ?? 0) + 1;
    return { found: listed, unread: null };
  }
  for (const query of [
    ...(firm.postcode ? [`${name} ${firm.postcode}`] : []),
    `${name} ${ctx.run.city_label}`,
  ]) {
    const urls = await webSearch(query, ctx.deadline);
    const found = await check(
      rankCandidates(ownSiteCandidates(urls, S.notOwnSite, S.findWebsites.maxUrls), firm.name),
      true,
    );
    if (found) return { found, unread: null };
  }
  return { found: null, unread };
}

/**
 * A site that looks like the firm's but refuses automated readers. It proves nothing and nothing on it
 * was read: the address is kept only so that a person can open it. Not kept when the firm's practice
 * already has a proven website. Source "derived": it comes from our web search, not from a page we read.
 */
async function keepUnreadSite(firmId: string, site: SiteCandidate): Promise<boolean> {
  const siblings = await siblingsOf(firmId);
  if (siblings.length) {
    const proven = must(
      await db()
        .from("firm")
        .select("id")
        .in("id", siblings)
        .not("website_domain", "is", null)
        .limit(1),
    ) as unknown[];
    if (proven.length) return false;
  }
  await saveFacts([
    {
      firm_id: firmId,
      key: FACT.webUnreadSite,
      status: "found",
      value: site.startUrl,
      source: "derived",
      source_url: site.startUrl,
      fetched_at: now(),
    },
  ]);
  return true;
}

/**
 * The phone matters to the people calling, and a firm whose website refuses us often still has a map
 * listing. One lookup by name and registered postcode; the listing is taken only when its postcode is the
 * registered postcode and its name is the firm's name as a phrase. Only the place ID is kept.
 */
export async function lookUpListing(
  ctx: Ctx,
  firm: PoolFirm,
): Promise<"found" | "not_found" | "possible" | "shared_with_sibling"> {
  const s = ctx.p.find!;
  const results = await searchByName(
    `${withoutLegalEnding(firm.name)} ${firm.postcode}`,
    ctx.deadline,
  );
  s.placeLookups = (s.placeLookups ?? 0) + 1;
  const hit = results.find(
    (r) =>
      r.operating && r.postcode === firm.postcode && companyNameOnPage(r.name, firm.name) !== null,
  );
  if (!hit) return "not_found";
  const holder = (
    must(
      await db().from("firm").select("id, company_number").eq("google_place_id", hit.placeId),
    ) as { id: string; company_number: string | null }[]
  )[0];
  if (!holder) {
    const rows = must(
      await db()
        .from("firm")
        .update({ google_place_id: hit.placeId })
        .eq("id", firm.id)
        .is("google_place_id", null)
        .select("id"),
    ) as unknown[];
    return rows.length ? "found" : "not_found";
  }
  if (holder.id === firm.id) return "found";
  if (!holder.company_number) {
    // The listing was known as a record of its own: now it is this firm's.
    return (must(
      await db().rpc("merge_google_firm", { p_google_firm: holder.id, p_ch_firm: firm.id }),
    ) as string) === "merged"
      ? "found"
      : "possible";
  }
  if ((await siblingsOf(firm.id)).includes(holder.id)) return "shared_with_sibling";
  await possibleLink(firm.id, holder.id, ["name_postcode"]);
  return "possible";
}

/**
 * Keeps a proven website: the pages, the proof as facts with quote and page, and the address on the firm.
 * The address comes from a web search and was proven on the firm's own pages, so Google's rule
 * ("store nothing but the place ID") does not apply to it and it may be saved in firm.website_domain.
 */
async function keepProvenSite(firmId: string, found: Found): Promise<void> {
  const fetchedAt = now();
  const rows = must(
    await db()
      .from("page_snapshot")
      .insert(
        found.pages.map((p) => ({
          firm_id: firmId,
          url: p.url,
          content_text: p.text,
          content_hash: createHash("sha256").update(p.text).digest("hex"),
          fetched_at: fetchedAt,
        })),
      )
      .select("id, url"),
  ) as { id: string; url: string }[];
  // The home address we read ourselves: the website reader starts there ("www." or not, http or https, as it answered).
  await saveFacts([
    {
      firm_id: firmId,
      key: FACT.webUrl,
      status: "found",
      value: found.pages[0].url,
      source: "derived",
      source_url: found.pages[0].url,
      fetched_at: fetchedAt,
    },
  ]);
  await saveFacts(
    found.proof.evidence.flatMap((e) => {
      const page = rows.find((r) => r.url === e.page.url);
      if (!page) return [];
      return [
        {
          firm_id: firmId,
          key: e.key,
          status: "found" as const,
          value: e.value,
          source: "website" as const,
          source_url: e.page.url,
          quote: e.quote,
          page_snapshot_id: page.id,
          fetched_at: fetchedAt,
        },
      ];
    }),
  );
  must(
    await db()
      .from("firm")
      .update({ website_domain: found.site.domain })
      .eq("id", firmId)
      .is("website_domain", null),
  );
  // An address kept earlier as "could not be read" is no longer the answer.
  must(
    await db()
      .from("fact")
      .update({ superseded_at: fetchedAt })
      .eq("firm_id", firmId)
      .eq("key", FACT.webUnreadSite)
      .is("superseded_at", null),
  );
}

const findWebsites: Step = async (ctx) => {
  if (!webSearchKey()) {
    ctx.p.text =
      "Websites were not searched for: the OpenRouter key is missing (OPENROUTER_API_KEY).";
    return "next";
  }
  const s = (ctx.p.find ??= {
    queue: null,
    i: 0,
    recent: 0,
    searches: 0,
    costUsd: 0,
    sitesRead: 0,
    proven: { company_number: 0, postcode_and_name: 0, full_name: 0 },
    discarded: 0,
    withWebsite: [],
  });
  const firms = (await poolFirms(ctx.run)).filter(
    (f): f is PoolFirm & { company_number: string } => !!f.company_number && !f.website_domain,
  );
  // A search that was stopped and continues with a newer way of looking starts its list again.
  if (s.queue && s.method !== S.findWebsites.methodSince) {
    s.queue = null;
    s.i = 0;
  }
  if (!s.queue) {
    s.method = S.findWebsites.methodSince;
    const since = [freshSince(), S.findWebsites.methodSince].sort().at(-1)!;
    const withPages = await firmsWithPages(firms.map((f) => f.id));
    const ids = firms.filter((f) => !withPages.has(f.id)).map((f) => f.id);
    const order = await topByClientsInSectors(ids);
    const top = [...order, ...ids.filter((id) => !order.includes(id))].slice(
      0,
      S.findWebsites.maxFirms,
    );
    const recent = new Set<string>();
    for (const part of chunks(top, 100)) {
      const rows = must(
        await db()
          .from("website_lookup")
          .select("firm_id")
          .in("firm_id", part)
          .gte("web_search_at", since),
      ) as { firm_id: string }[];
      for (const r of rows) recent.add(r.firm_id);
    }
    s.queue = top.filter((id) => !recent.has(id));
    s.recent = recent.size;
    await ctx.save();
  }
  const firmOf = new Map(firms.map((f) => [f.id, f]));
  const provenCount = () =>
    s.proven.company_number + s.proven.postcode_and_name + s.proven.full_name;
  const count = () => {
    s.searches += webSearchCalls.requests;
    s.costUsd = Math.round((s.costUsd + webSearchCalls.costUsd) * 1e6) / 1e6;
    webSearchCalls.requests = webSearchCalls.costUsd = 0;
  };
  // A slow website must not let the lease run out while we wait for it.
  const alive = setInterval(() => void ctx.save().catch(() => {}), 20_000);
  try {
    while (s.i < s.queue.length) {
      if (ctx.outOfTime()) return "more";
      const batch = s.queue
        .slice(s.i, s.i + S.findWebsites.together)
        .flatMap((id) => firmOf.get(id) ?? []);
      const results = await Promise.all(batch.map((firm) => findSiteOf(ctx, firm)));
      for (const [n, firm] of batch.entries()) {
        const { found, unread } = results[n];
        let outcome: string = found ? "found" : "not_found";
        const row: Record<string, unknown> = {
          firm_id: firm.id,
          looked_up_at: now(),
          web_search_at: now(),
        };
        if (found) {
          await keepProvenSite(firm.id, found);
          s.proven[found.proof.kind]++;
          s.withWebsite.push(firm.id);
        } else {
          s.discarded++;
          if (unread && (await keepUnreadSite(firm.id, unread)))
            s.unreadKept = (s.unreadKept ?? 0) + 1;
          // No proven site: at least the practice's map listing, for the phone. Asked once in 30 days.
          const earlier = (
            must(
              await db().from("website_lookup").select("place_lookup_at").eq("firm_id", firm.id),
            ) as { place_lookup_at: string | null }[]
          )[0];
          const asked = !!earlier?.place_lookup_at && earlier.place_lookup_at >= freshSince();
          if (googlePlacesKey() && firm.postcode && !asked && !(await practicePlaceId(firm.id))) {
            outcome = await lookUpListing(ctx, firm);
            row.place_lookup_at = now();
            if (outcome === "found") s.placesFound = (s.placesFound ?? 0) + 1;
          }
        }
        must(
          await db()
            .from("website_lookup")
            .upsert({ ...row, outcome }, { onConflict: "firm_id" }),
        );
      }
      s.i += S.findWebsites.together;
      count();
      tally(ctx);
      await ctx.save(
        `Searching the web for firm websites: ${Math.min(s.i, s.queue.length)} of ${s.queue.length}, ${provenCount()} proven`,
      );
    }
  } finally {
    clearInterval(alive);
    count();
  }
  ctx.p.text =
    `Searched the web for the website of ${s.queue.length} firms: ${provenCount()} proven on the site itself ` +
    `(${s.proven.company_number} by company number, ${s.proven.postcode_and_name} by postcode and name, ${s.proven.full_name} by full registered name), ` +
    `${s.discarded} not found (${s.unreadKept ?? 0} of them have a site that refuses automated readers, kept for a person to open; ` +
    `${s.placeLookups ?? 0} looked up on Google by name and postcode, ${s.placesFound ?? 0} listings found). ${s.recent} were searched for in the last ${S.recheckAfterDays} days. ${s.searches} searches, about $${s.costUsd.toFixed(2)}.`;
  return "next";
};

// ---- 7. Read the website of every firm that has one ---------------------------
/**
 * Contact details belong to the practice, not to one legal entity. For the companies of one practice:
 * a proven website is given to every company that has none; a "possible duplicate" between two of them
 * is removed (they are one practice, not a doubt); and a company without a listing of its own, whose
 * sibling has one, is remembered as "shared_with_sibling". Returns the firms that can use a sibling's listing.
 */
export async function tidyPractices(firms: PoolFirm[]): Promise<Set<string>> {
  const registered = firms.filter((f) => f.company_number);
  const firmOf = new Map(registered.map((f) => [f.id, f]));
  const practices = await practicesAmong(registered.map((f) => f.id));
  const viaSibling = new Set<string>();
  const done = new Set<string>();
  // The address the website reader starts at, per firm with a proven website.
  const startOf = new Map<string, FactInput>();
  const withDomain = registered.filter((f) => f.website_domain).map((f) => f.id);
  for (const f of await currentFacts(withDomain, [FACT.webUrl])) {
    if (f.status === "found" && typeof f.value === "string") {
      startOf.set(f.firm_id, {
        firm_id: f.firm_id,
        key: FACT.webUrl,
        status: "found",
        value: f.value,
        source: "derived",
        source_url: f.source_url,
        fetched_at: f.fetched_at,
      });
    }
  }
  // A website proven before that address was kept: take it from the home page we saved then.
  for (const id of withDomain.filter((x) => !startOf.has(x))) {
    const pages = must(
      await db()
        .from("page_snapshot")
        .select("url, fetched_at")
        .eq("firm_id", id)
        .order("fetched_at")
        .limit(20),
    ) as { url: string; fetched_at: string }[];
    const home = pages.find(
      (p) => hostOf(p.url) === firmOf.get(id)!.website_domain && new URL(p.url).pathname === "/",
    );
    if (!home) continue;
    const fact: FactInput = {
      firm_id: id,
      key: FACT.webUrl,
      status: "found",
      value: home.url,
      source: "derived",
      source_url: home.url,
      fetched_at: home.fetched_at,
    };
    await saveFacts([fact]);
    startOf.set(id, fact);
  }
  for (const ids of practices.values()) {
    if (ids.length < 2 || done.has(ids[0])) continue;
    done.add(ids[0]);
    const members = ids.map((id) => firmOf.get(id)!);
    const domain = members.find((m) => m.website_domain)?.website_domain;
    if (domain) {
      const without = members.filter((m) => !m.website_domain);
      if (without.length)
        must(
          await db()
            .from("firm")
            .update({ website_domain: domain })
            .in(
              "id",
              without.map((m) => m.id),
            )
            .is("website_domain", null),
        );
      for (const m of without) m.website_domain = domain;
      const start = members.map((m) => startOf.get(m.id)).find(Boolean);
      const missing = members.filter((m) => m.website_domain === domain && !startOf.has(m.id));
      if (start && missing.length)
        await saveFacts(missing.map((m) => ({ ...start, firm_id: m.id })));
    }
    must(
      await db()
        .from("firm_link")
        .delete()
        .eq("state", "possible")
        .in("firm_a", ids)
        .in("firm_b", ids),
    );
    if (members.some((m) => m.google_place_id)) {
      const without = members.filter((m) => !m.google_place_id).map((m) => m.id);
      for (const id of without) viaSibling.add(id);
      if (without.length)
        must(
          await db()
            .from("website_lookup")
            .update({ outcome: "shared_with_sibling" })
            .in("firm_id", without)
            .eq("outcome", "possible"),
        );
    }
  }
  return viaSibling;
}

type ExtractModule = {
  extractFirm?: (firmId: string) => Promise<{ ok: boolean; reason?: string }>;
  refreshSizeLabel?: (firmId: string) => Promise<unknown>;
};
/** The website reader is another part of the app. Null when it cannot be loaded. */
async function extractModule(): Promise<ExtractModule | null> {
  try {
    return (await import("@/lib/extract")) as ExtractModule;
  } catch {
    return null;
  }
}

const websites: Step = async (ctx) => {
  const s = (ctx.p.extract ??= { queue: null, i: 0, ok: 0, failed: 0 });
  if (!s.queue) {
    const firms = await poolFirms(ctx.run);
    const viaSibling = await tidyPractices(firms);
    const known = new Set([
      ...(ctx.p.places?.withWebsite ?? []),
      ...(ctx.p.find?.withWebsite ?? []),
    ]);
    const withSite = firms
      .filter((f) => !!f.website_domain || known.has(f.id) || viaSibling.has(f.id))
      .map((f) => f.id);
    const recent = await firmsReadSince(withSite, freshSince());
    // Best first, so a stop still leaves the firms that matter most read.
    const order = await topByClientsInSectors(withSite);
    const todo = [...order, ...withSite.filter((id) => !order.includes(id))].filter(
      (id) => !recent.has(id),
    );
    s.queue = todo.slice(0, S.extract.maxFirms);
    s.recent = recent.size;
    s.blocked = 0;
    await ctx.save();
  }
  const summary = () =>
    `Websites read: ${s.ok} now, ${s.recent ?? 0} already read in the last ${S.recheckAfterDays} days, ` +
    `${s.blocked ?? 0} not read because their robots.txt does not allow it, ${s.failed - (s.blocked ?? 0)} could not be read`;
  if (s.i >= s.queue.length) {
    ctx.p.text =
      s.queue.length || s.recent ? summary() : "No firm website is known, so no website was read";
    return "next";
  }
  const extractFirm = (await extractModule())?.extractFirm;
  if (typeof extractFirm !== "function") {
    ctx.p.text = `Reading websites skipped: the website reader is not available. ${s.queue.length} firms are waiting.`;
    return "next";
  }
  // A slow website must not let the lease run out while we wait for it.
  const alive = setInterval(() => void ctx.save().catch(() => {}), 20_000);
  try {
    while (s.i < s.queue.length) {
      if (ctx.outOfTime()) return "more";
      const batch = s.queue.slice(s.i, s.i + S.extract.together);
      const results = await Promise.all(
        batch.map((id) =>
          extractFirm(id).catch((e: unknown) => ({
            ok: false,
            reason: e instanceof Error ? e.message : String(e),
          })),
        ),
      );
      for (const r of results) {
        if (r.ok) s.ok++;
        else {
          s.failed++;
          s.lastReason = r.reason;
          if (/robots\.txt does not allow/i.test(r.reason ?? "")) s.blocked = (s.blocked ?? 0) + 1;
        }
      }
      s.i += batch.length;
      tally(ctx);
      await ctx.save(`Reading firm websites: ${s.i} of ${s.queue.length}`);
    }
  } finally {
    clearInterval(alive);
  }
  ctx.p.text = summary();
  return "next";
};

// ---- 8. Join Google-only records to Companies House by the number on their own website ----
type FirmRow = {
  id: string;
  name: string;
  company_number: string | null;
  google_place_id: string | null;
};
type Hit = { number: string; quote: string; pageId: string; url: string; fetchedAt: string };

/** Every company number printed on the firm's saved pages, newest pages first. Also the page texts, for name checks. */
type SavedPage = { id: string; url: string; content_text: string; fetched_at: string };
async function numbersOnSavedPages(
  firmId: string,
): Promise<{ hits: Hit[]; text: string; pages: SavedPage[] }> {
  const pages = must(
    await db()
      .from("page_snapshot")
      .select("id, url, content_text, fetched_at")
      .eq("firm_id", firmId)
      .order("fetched_at", { ascending: false })
      .limit(S.link.maxPagesPerFirm),
  ) as SavedPage[];
  const hits = new Map<string, Hit>();
  for (const page of pages) {
    for (const n of companyNumbersOnPage(page.content_text)) {
      if (!hits.has(n.number))
        hits.set(n.number, { ...n, pageId: page.id, url: page.url, fetchedAt: page.fetched_at });
    }
  }
  return { hits: [...hits.values()], text: pages.map((p) => p.content_text).join(" "), pages };
}

const numberFact = (firmId: string, hit: Hit | null): FactInput =>
  hit
    ? {
        firm_id: firmId,
        key: WEB_COMPANY_NUMBER,
        status: "found",
        value: hit.number,
        source: "website",
        source_url: hit.url,
        quote: hit.quote,
        page_snapshot_id: hit.pageId,
        fetched_at: hit.fetchedAt,
      }
    : {
        firm_id: firmId,
        key: WEB_COMPANY_NUMBER,
        status: "not_found",
        value: null,
        source: "website",
        source_url: null,
        fetched_at: now(),
      };

async function possibleLink(
  a: string,
  b: string,
  matchedOn: string[] = ["company_number"],
): Promise<void> {
  const [firm_a, firm_b] = [a, b].sort();
  must(
    await db()
      .from("firm_link")
      .upsert(
        { firm_a, firm_b, matched_on: matchedOn },
        { onConflict: "firm_a,firm_b", ignoreDuplicates: true },
      ),
  );
}

/**
 * Is this company really the firm behind the website? Yes when it is an accounting company, or when its
 * registered name is written on the firm's pages. A number alone could belong to someone else named on the site.
 */
export function companyFitsSite(company: ChCompany, siteText: string): boolean {
  if ((company.sic_codes ?? []).some((c) => (S.accountingSic as readonly string[]).includes(c)))
    return true;
  const name = normaliseName(company.company_name);
  return name.length >= 6 && ` ${normaliseName(siteText)} `.includes(` ${name} `);
}

/** A Google-only record becomes a full Companies House firm, with the same facts as every other firm. */
async function upgrade(
  run: RunRef,
  firm: FirmRow,
  company: ChCompany,
  deadline: number,
): Promise<boolean> {
  const fetchedAt = now();
  const changed = must(
    await db()
      .from("firm")
      .update({
        company_number: company.company_number,
        name: company.company_name,
        legal_form: legalForm(company.company_type),
      })
      .eq("id", firm.id)
      .is("company_number", null)
      .select("id"),
  ) as unknown[];
  if (!changed.length) return false;
  await saveCompanies(run, [company], fetchedAt);
  await savePeople(firm.id, company.company_number, deadline);
  const postcode = normalisePostcode(company.registered_office_address?.postal_code);
  await saveEstimate(
    {
      id: firm.id,
      name: company.company_name,
      company_number: company.company_number,
      google_place_id: firm.google_place_id,
      website_domain: null,
      postcode,
      address_key: addressKey(company.registered_office_address),
    },
    deadline,
  );
  return true;
}

/** Proof that a listing's own website names a Companies House company. */
const WEB_COMPANY_NAME_MATCH = "web.company_name_match";

/**
 * A "possible duplicate" pair already shares name and postcode. When the listing's own saved pages also
 * write the Companies House company's name, that is the second signal, and the two are joined.
 * Nothing is joined when the pages name more than one of the candidates.
 */
async function joinByName(ctx: Ctx, firm: FirmRow, pages: SavedPage[]): Promise<boolean> {
  const links = must(
    await db()
      .from("firm_link")
      .select("firm_a, firm_b")
      .eq("state", "possible")
      .contains("matched_on", ["name_postcode"])
      .or(`firm_a.eq.${firm.id},firm_b.eq.${firm.id}`),
  ) as { firm_a: string; firm_b: string }[];
  const otherIds = links.map((l) => (l.firm_a === firm.id ? l.firm_b : l.firm_a));
  if (!otherIds.length) return false;
  const twins = must(
    await db()
      .from("firm")
      .select("id, name, company_number, google_place_id")
      .in("id", otherIds)
      .not("company_number", "is", null),
  ) as FirmRow[];
  const named = twins.flatMap((twin) => {
    for (const page of pages) {
      const quote = companyNameOnPage(page.content_text, twin.name);
      if (quote) return [{ twin, page, quote }];
    }
    return [];
  });
  if (named.length !== 1) return false;
  const { twin, page, quote } = named[0];
  if (
    (must(
      await db().rpc("merge_google_firm", { p_google_firm: firm.id, p_ch_firm: twin.id }),
    ) as string) !== "merged"
  )
    return false;
  await addToPool(ctx.run, [twin.id]);
  await saveFacts([
    {
      firm_id: twin.id,
      key: WEB_COMPANY_NAME_MATCH,
      status: "found",
      value: twin.name,
      source: "website",
      source_url: page.url,
      quote,
      page_snapshot_id: page.id,
      fetched_at: page.fetched_at,
    },
  ]);
  const refresh = (await extractModule())?.refreshSizeLabel;
  if (typeof refresh === "function") await refresh(twin.id);
  return true;
}

async function linkOne(
  ctx: Ctx,
  firmId: string,
  refreshSize: (id: string) => Promise<void>,
): Promise<void> {
  const s = ctx.p.link!;
  const firm = (
    must(
      await db().from("firm").select("id, name, company_number, google_place_id").eq("id", firmId),
    ) as FirmRow[]
  )[0];
  if (!firm) return; // joined to another record earlier
  const { hits, text, pages } = await numbersOnSavedPages(firm.id);

  if (firm.company_number) {
    // Already a Companies House firm: keep the proof when its own number is on its website.
    const own = hits.find((h) => h.number === firm.company_number);
    if (own) {
      await saveFacts([numberFact(firm.id, own)]);
      s.withNumber++;
    } else if (!hits.length) {
      // No number printed: keep the proof when the site writes the firm's registered name.
      for (const page of pages) {
        const quote = companyNameOnPage(page.content_text, firm.name);
        if (!quote) continue;
        await saveFacts([
          {
            firm_id: firm.id,
            key: WEB_COMPANY_NAME_MATCH,
            status: "found",
            value: firm.name,
            source: "website",
            source_url: page.url,
            quote,
            page_snapshot_id: page.id,
            fetched_at: page.fetched_at,
          },
        ]);
        break;
      }
    } else if (hits.length && !companyNumbersIn(text, [firm.company_number]).length) {
      // The number of another company of the same practice: the site is the practice's, so it is this firm's too.
      const siblings = await siblingsOf(firm.id);
      const theirs = siblings.length
        ? (
            must(await db().from("firm").select("company_number").in("id", siblings)) as {
              company_number: string | null;
            }[]
          ).map((f) => f.company_number)
        : [];
      if (hits.some((h) => theirs.includes(h.number))) return;
      // The site prints a company number and it is not this firm's: the website was matched to the wrong firm.
      must(await db().rpc("unmatch_website", { p_firm_id: firm.id }));
      await refreshSize(firm.id);
      s.rejected = (s.rejected ?? 0) + 1;
    }
    return;
  }
  if (!hits.length) {
    if (await joinByName(ctx, firm, pages)) {
      s.byName = (s.byName ?? 0) + 1;
    } else {
      await saveFacts([numberFact(firm.id, null)]);
    }
    return;
  }
  s.withNumber++;

  const saved = must(
    await db()
      .from("firm")
      .select("id, name, company_number, google_place_id")
      .in(
        "company_number",
        hits.map((h) => h.number),
      ),
  ) as FirmRow[];
  if (saved.length === 1) {
    const target = saved[0];
    const hit = hits.find((h) => h.number === target.company_number)!;
    const outcome = must(
      await db().rpc("merge_google_firm", { p_google_firm: firm.id, p_ch_firm: target.id }),
    ) as string;
    if (outcome === "merged") {
      await addToPool(ctx.run, [target.id]);
      await saveFacts([numberFact(target.id, hit)]);
      await refreshSize(target.id);
      s.merged++;
    } else {
      // Sales history on the Google-only record, or the firm already has another listing: a person decides.
      await possibleLink(firm.id, target.id);
      await saveFacts([numberFact(firm.id, hit)]);
      s.possible++;
    }
    return;
  }
  if (saved.length > 1) {
    for (const target of saved) await possibleLink(firm.id, target.id);
    s.possible += saved.length;
    return;
  }

  // Not a firm we have: ask Companies House about each number (a site rarely shows more than one).
  const fits: { hit: Hit; company: ChCompany }[] = [];
  for (const hit of hits.slice(0, 3)) {
    const company = await companyByNumber(hit.number, ctx.deadline);
    if (company && company.company_status === "active" && companyFitsSite(company, text))
      fits.push({ hit, company });
  }
  if (fits.length !== 1) {
    if (hits.length === 1) await saveFacts([numberFact(firm.id, hits[0])]);
    s.unsure++;
    return;
  }
  if (await upgrade(ctx.run, firm, fits[0].company, ctx.deadline)) {
    await saveFacts([numberFact(firm.id, fits[0].hit)]);
    await refreshSize(firm.id);
    s.upgraded++;
  }
}

const link: Step = async (ctx) => {
  const s = (ctx.p.link ??= {
    queue: null,
    i: 0,
    merged: 0,
    upgraded: 0,
    withNumber: 0,
    possible: 0,
    unsure: 0,
  });
  if (!s.queue) {
    const firms = await poolFirms(ctx.run);
    const withPages = await firmsWithPages(firms.map((f) => f.id));
    s.queue = firms.filter((f) => withPages.has(f.id)).map((f) => f.id);
    await ctx.save();
  }
  const refresh = (await extractModule())?.refreshSizeLabel;
  const refreshSize = async (id: string) => {
    if (typeof refresh === "function") await refresh(id);
  };
  while (s.i < s.queue.length) {
    if (ctx.outOfTime()) return "more";
    await linkOne(ctx, s.queue[s.i], refreshSize);
    s.i++;
    await ctx.save(
      `Matching firms by the company number on their website: ${s.i} of ${s.queue.length}`,
    );
  }
  // Firms were joined and websites shared: the stored practice keys (one call per practice) are brought up to date.
  // Loaded here, not at the top: the pick code itself uses parts of the search.
  const { refreshPracticeKeys } = await import("@/lib/pick/practice-keys");
  await refreshPracticeKeys();
  const e = ctx.p.extract;
  const f = ctx.p.find;
  const g = ctx.p.google;
  ctx.p.text =
    (f
      ? `Websites found by web search and proven on the site: ${f.proven.company_number + f.proven.postcode_and_name + f.proven.full_name} of ${f.queue?.length ?? 0} firms (${f.searches} searches, about $${f.costUsd.toFixed(2)}). `
      : "") +
    (s.rejected
      ? `${s.rejected} websites showed another company's number and were taken off again. `
      : "") +
    (g ? `Google requests: ${g.textSearch} text searches, ${g.details} place details. ` : "") +
    `Websites read: ${e?.ok ?? 0} now, ${e?.recent ?? 0} read earlier, ${e?.blocked ?? 0} blocked by robots.txt. ` +
    `Company number found on ${s.withNumber} websites: ${s.merged} joined to a Companies House firm, ${s.upgraded} added from Companies House, ` +
    `${s.byName ?? 0} joined because the website names the company, ` +
    `${s.possible} left for a person, ${s.unsure} not sure.`;
  return "next";
};

export const STEPS: [string, Step][] = [
  ["start", start],
  ["companies_house", companiesHouse],
  ["people", people],
  ["clients", clients],
  ["dormant_check", dormantCheck],
  ["google_places", places],
  ["find_websites", findWebsites],
  ["websites", websites],
  ["link", link],
];
