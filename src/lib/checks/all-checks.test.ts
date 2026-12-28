import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "../../../tests/setup/fake-db";
import type { CheckResult, GroupView } from "../contracts";
import type { FetchLike } from "../extract/fetch-pages";
import { FACT } from "../facts";
import { runChecksWith } from "./index";

/**
 * The checks, run against a made-up database in memory and a made-up repo folder. The database tests
 * (checks.test.ts) run the same checks against the real schema; here each rule is tried by itself.
 */
let database: FakeDb;
let group: GroupView | null;
vi.mock("../db", async (original) => ({
  ...(await original<typeof import("../db")>()),
  db: () => database.client,
}));
vi.mock("../pick", () => ({ currentGroup: async () => group }));

const roots: string[] = [];
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "all-checks-test-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const CLEAN_REPO = () =>
  repo({
    "src/a.ts": "export const a = 1;\n",
    "scripts/b.ts": "export const b = 2;\n",
    "package.json": '{"dependencies":{"next":"1"}}',
  });
const noNetwork: FetchLike = async () => {
  throw new Error("a unit test never opens a source");
};
const firm = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `Qqmadeup ${id} accountants`,
  company_number: `0000000${id}`,
  google_place_id: null,
  website_domain: null,
  legal_form: "ltd",
  size_label: "solo",
  ...over,
});
let factNumber = 0;
const fact = (
  firm_id: string,
  key: string,
  value: unknown,
  over: Record<string, unknown> = {},
) => ({
  id: `fact-${++factNumber}`,
  firm_id,
  key,
  status: "found",
  value,
  is_estimate: key.startsWith("estimate."),
  source: "companies_house",
  source_url: "https://example.test/source",
  quote: null,
  page_snapshot_id: null,
  fetched_at: "2026-03-01T09:00:00Z",
  superseded_at: null,
  removed_at: null,
  removed_reason: null,
  ...over,
});
const active = (firm_id: string) => [
  fact(firm_id, FACT.chStatus, { status: "active" }),
  fact(firm_id, FACT.chSicCodes, ["69201"]),
];
const groupOf = (...firmIds: string[]): GroupView => ({
  groupId: "g1",
  cityKey: "zz-test-place",
  seq: 1,
  rulesVersion: 3,
  note: null,
  members: firmIds.map((firmId, i) => ({ firmId, position: i + 1, slot: "solo", reason: "TEST" })),
});

type Tables = Record<string, Record<string, unknown>[]>;
const NOTHING_WAITS = { waiting: 0, oldest_seconds: null, oldest_kind: null, set_aside: 0 };
async function run(
  tables: Tables,
  deps: { root?: string; fetchImpl?: FetchLike; companiesHouseKey?: string | null } = {},
  backgroundWork: Record<string, unknown> = NOTHING_WAITS,
) {
  database = fakeDb(
    {
      fact: [],
      firm: [],
      page_snapshot: [],
      search_run: [],
      pool_member: [],
      firm_office: [],
      group_member: [],
      do_not_contact: [],
      firm_status: [],
      ...tables,
    },
    { background_work_age: () => backgroundWork },
  );
  const results = await runChecksWith("zz-test-place", {
    root: deps.root ?? CLEAN_REPO(),
    fetchImpl: deps.fetchImpl ?? noNetwork,
    companiesHouseKey: deps.companiesHouseKey ?? null,
  });
  return (id: string): CheckResult => results.find((r) => r.id === id)!;
}

beforeEach(() => {
  group = groupOf("1", "2");
  factNumber = 0;
});

describe("running the checks", () => {
  it("gives eleven results in a fixed order, each with a title, a status and the time it ran", async () => {
    database = fakeDb({});
    const results = await runChecksWith("zz-test-place", {
      root: CLEAN_REPO(),
      fetchImpl: noNetwork,
      companiesHouseKey: null,
    });
    expect(results.map((r) => r.id)).toEqual([
      "facts_have_sources",
      "quotes_in_saved_pages",
      "sources_reopened",
      "firms_active_accountants",
      "shared_offices",
      "no_place_in_code",
      "no_phone_or_email",
      "no_double_contact",
      "simulated_call_label",
      "transcript_once",
      "background_work_waiting",
    ]);
    for (const r of results) {
      expect(r.title.length).toBeGreaterThan(10);
      expect(["pass", "fail", "not_run"]).toContain(r.status);
      expect(Number.isNaN(Date.parse(r.ranAt))).toBe(false);
    }
  });

  it("does not run the checks about a list when the city has no list yet, and says why", async () => {
    group = null;
    const result = await run({});
    for (const id of [
      "facts_have_sources",
      "quotes_in_saved_pages",
      "sources_reopened",
      "firms_active_accountants",
    ]) {
      expect(result(id)).toMatchObject({
        status: "not_run",
        detail: "No group has been picked for this city yet.",
      });
    }
  });

  it("a check that cannot finish is reported as not run with the reason, and the others still run", async () => {
    database = fakeDb({});
    database.client.from = (() => {
      throw new Error("TEST database is away");
    }) as never;
    const results = await runChecksWith("zz-test-place", {
      root: CLEAN_REPO(),
      fetchImpl: noNetwork,
      companiesHouseKey: null,
    });
    expect(results.find((r) => r.id === "facts_have_sources")).toMatchObject({
      status: "not_run",
      detail: "This check could not finish: TEST database is away",
    });
    expect(results.find((r) => r.id === "no_phone_or_email")!.status).toBe("pass");
    expect(results).toHaveLength(11);
  });
});

describe("every fact has a source and a date, and every estimate says so", () => {
  const tables = (...extra: Record<string, unknown>[]): Tables => ({
    firm: [firm("1"), firm("2")],
    fact: [...active("1"), ...active("2"), fact("1", FACT.estClients, 12), ...extra],
  });

  it("passes when they do, and counts what it looked at", async () => {
    const result = await run(tables());
    expect(result("facts_have_sources")).toMatchObject({
      status: "pass",
      detail: expect.stringContaining("5 facts of 2 firms checked"),
    });
    expect(result("facts_have_sources").detail).toContain('all 1 estimates are marked "estimate"');
  });

  it.each([
    [
      "a found fact has no source link",
      fact("2", FACT.webBody, "ICAEW", { source_url: null }),
      "web.professional_body of firm 2 has no source link",
    ],
    [
      "a fact has no date",
      fact("2", FACT.webBody, "ICAEW", { fetched_at: null }),
      "web.professional_body of firm 2 has no date",
    ],
    [
      "an estimate is not marked as one",
      fact("2", FACT.estClientsInSectors, { bySector: {} }, { is_estimate: false }),
      "estimate.clients_in_sectors of firm 2 is not marked as an estimate",
    ],
  ])("fails when %s", async (_what, bad, detail) => {
    expect((await run(tables(bad)))("facts_have_sources")).toEqual(
      expect.objectContaining({ status: "fail", detail }),
    );
  });

  it("does not ask a 'not found' fact for a source link, and does not look at facts of firms outside the list", async () => {
    const result = await run(
      tables(
        fact("2", FACT.webBody, null, { status: "not_found", source_url: null }),
        fact("9", FACT.webBody, "ICAEW", { source_url: null }),
      ),
    );
    expect(result("facts_have_sources").status).toBe("pass");
  });

  it("lists at most eight problems and counts the rest", async () => {
    const many = Array.from({ length: 11 }, () =>
      fact("2", FACT.webBody, "ICAEW", { source_url: null }),
    );
    database = fakeDb({});
    const detail = (
      await run({
        firm: [firm("1"), firm("2")],
        fact: many.map((f, i) => ({ ...f, firm_id: i % 2 ? "1" : "2", key: `web.made_up_${i}` })),
      })
    )("facts_have_sources").detail;
    expect(detail.split("; ")).toHaveLength(9);
    expect(detail).toMatch(/; and 3 more$/);
  });
});

describe("every website quote is an exact piece of the saved page", () => {
  const page = {
    id: "snap-1",
    content_text: "We are a firm of accountants. We work with builders and with shops.",
  };
  const web = (
    key: string,
    value: unknown,
    quote: string | null,
    over: Record<string, unknown> = {},
  ) =>
    fact("1", key, value, {
      source: "website",
      quote,
      page_snapshot_id: "snap-1",
      source_url: "https://example.test/about",
      ...over,
    });

  it("passes when each quote is in its page, counting each sector quote by itself", async () => {
    const sectors = web(
      FACT.webSectors,
      [
        {
          sector: "construction",
          quote: "We work with builders",
          page_snapshot_id: "snap-1",
          url: "https://example.test/about",
        },
        {
          sector: "retail",
          quote: "with shops",
          page_snapshot_id: "snap-1",
          url: "https://example.test/about",
        },
      ],
      null,
    );
    const result = await run({
      firm: [firm("1"), firm("2")],
      page_snapshot: [page],
      fact: [web(FACT.webIsPractice, true, "We are a firm   of accountants."), sectors],
    });
    expect(result("quotes_in_saved_pages")).toMatchObject({
      status: "pass",
      detail: expect.stringContaining("3 quotes of 2 website facts"),
    });
  });

  it.each([
    ["the quote is not in the page", { quote: "We are chartered accountants." }],
    ["the saved page is gone", { page_snapshot_id: "snap-gone" }],
    ["the fact names no saved page", { page_snapshot_id: null }],
    ["the fact has no quote", { quote: null }],
  ])("removes the fact and fails when %s", async (_what, over) => {
    const bad = web(FACT.webBody, "ICAEW", "We are a firm of accountants.", over);
    const good = web(FACT.webIsPractice, true, "We are a firm of accountants.");
    const result = await run({ firm: [firm("1")], page_snapshot: [page], fact: [bad, good] });
    expect(result("quotes_in_saved_pages")).toMatchObject({
      status: "fail",
      detail: expect.stringContaining("web.professional_body of firm 1"),
    });
    expect(database.tables.fact.find((f) => f.id === bad.id)).toMatchObject({
      removed_reason: "The quote is not in the saved text of its page.",
    });
    expect(database.tables.fact.find((f) => f.id === bad.id)!.removed_at).toBeTruthy();
    expect(database.tables.fact.find((f) => f.id === good.id)!.removed_at).toBeNull();
  });

  it("removes a sectors fact when one of its quotes is not in the page", async () => {
    const sectors = web(
      FACT.webSectors,
      [
        { sector: "construction", quote: "We work with builders", page_snapshot_id: "snap-1" },
        { sector: "retail", quote: "We work with retailers", page_snapshot_id: "snap-1" },
      ],
      null,
    );
    expect(
      (await run({ firm: [firm("1")], page_snapshot: [page], fact: [sectors] }))(
        "quotes_in_saved_pages",
      ).status,
    ).toBe("fail");
    expect(database.tables.fact[0].removed_at).toBeTruthy();
  });

  it("is not run when the firms of the list have no website facts", async () => {
    expect(
      (await run({ firm: [firm("1")], fact: active("1") }))("quotes_in_saved_pages").status,
    ).toBe("not_run");
  });
});

describe("every source is opened again", () => {
  const register =
    (status: string, httpStatus = 200): FetchLike =>
    async (url) => {
      if (!String(url).startsWith("https://api.company-information.service.gov.uk/company/"))
        throw new Error(`unexpected address ${String(url)}`);
      return new Response(JSON.stringify({ company_status: status }), { status: httpStatus });
    };
  const tables = (): Tables => ({
    firm: [firm("1"), firm("2")],
    fact: [...active("1"), ...active("2")],
  });

  it("passes when the register still shows what we saved", async () => {
    const result = await run(tables(), {
      fetchImpl: register("active"),
      companiesHouseKey: "test-only-key",
    });
    expect(result("sources_reopened")).toMatchObject({
      status: "pass",
      detail: "Opened 2 sources again: every saved fact still matches.",
    });
  });

  it("removes a status the register no longer shows, and the next check then fails for that firm", async () => {
    const result = await run(tables(), {
      fetchImpl: register("dissolved"),
      companiesHouseKey: "test-only-key",
    });
    expect(result("sources_reopened")).toMatchObject({
      status: "fail",
      detail: expect.stringContaining("2 facts no longer match and were removed"),
    });
    const removed = database.tables.fact.filter((f) => f.removed_at);
    expect(removed.map((f) => f.key)).toEqual([FACT.chStatus, FACT.chStatus]);
    expect(removed[0].removed_reason).toBe(
      'Companies House now shows "dissolved", we had saved "active".',
    );
    expect(result("firms_active_accountants")).toMatchObject({
      status: "fail",
      detail: expect.stringContaining(
        "firm 1: its Companies House status no longer matches the register",
      ),
    });
  });

  it("concludes nothing, and removes nothing, when the register cannot be reached", async () => {
    const result = await run(tables(), {
      fetchImpl: register("dissolved", 503),
      companiesHouseKey: "test-only-key",
    });
    expect(result("sources_reopened")).toMatchObject({
      status: "not_run",
      detail: expect.stringContaining("2 could not be opened, so nothing was concluded about them"),
    });
    expect(database.tables.fact.every((f) => f.removed_at === null)).toBe(true);
  });

  it("says so when the register's key is not set, and opens nothing", async () => {
    const result = await run(tables(), { fetchImpl: noNetwork, companiesHouseKey: null });
    expect(result("sources_reopened")).toMatchObject({
      status: "not_run",
      detail:
        "No source could be opened again. Companies House was not opened again for 2 firms: its API key is not set.",
    });
  });
});

describe("every firm in the list is known to be an accounting firm, and none is shown as closed", () => {
  // A website fact needs its quote in a saved page, or the check on quotes removes it before this one looks.
  const page = { id: "snap-1", content_text: "TEST sentence about what this firm does." };
  const practice = (firm_id: string, value: boolean) =>
    fact(firm_id, FACT.webIsPractice, value, {
      source: "website",
      quote: "TEST sentence about what this firm does.",
      page_snapshot_id: "snap-1",
    });

  it("passes for a firm its website calls a practice and for one the register shows as an active accounting firm", async () => {
    const result = await run({
      firm: [firm("1", { company_number: null }), firm("2")],
      page_snapshot: [page],
      fact: [practice("1", true), ...active("2")],
    });
    expect(result("firms_active_accountants")).toMatchObject({
      status: "pass",
      detail: expect.stringContaining("Of 2 firms, 1 have a website quote"),
    });
    expect(result("firms_active_accountants").detail).toContain("1 are known from Companies House");
  });

  it.each([
    [
      "its website says it is not a practice, whatever the register says",
      [practice("1", false), ...active("1")],
      "firm 1: its website says it is not an accounting practice",
    ],
    [
      "the register shows it as not active",
      [fact("1", FACT.chStatus, { status: "dissolved" }), practice("1", true)],
      "firm 1: not active on Companies House",
    ],
    [
      "its business code is not an accounting one",
      [fact("1", FACT.chStatus, { status: "active" }), fact("1", FACT.chSicCodes, ["47110"])],
      "firm 1: nothing confirms it is an accounting firm",
    ],
    ["nothing at all is known about it", [], "firm 1: nothing confirms it is an accounting firm"],
  ])("fails when %s", async (_what, facts, detail) => {
    const result = await run({
      firm: [firm("1"), firm("2")],
      page_snapshot: [page],
      fact: [...facts, ...active("2")],
    });
    expect(result("firms_active_accountants")).toMatchObject({ status: "fail", detail });
  });

  it("a website answer whose quote is not in the saved page is taken away first, and then confirms nothing", async () => {
    group = groupOf("1");
    const result = await run({
      firm: [firm("1", { company_number: null })],
      page_snapshot: [{ ...page, content_text: "TEST other text." }],
      fact: [practice("1", true)],
    });
    expect(result("firms_active_accountants")).toMatchObject({
      status: "fail",
      detail: "firm 1: nothing confirms it is an accounting firm",
    });
  });

  it("fails when a firm of the list is missing from the firm table", async () => {
    const result = await run({ firm: [firm("2")], fact: active("2") });
    expect(result("firms_active_accountants")).toMatchObject({
      status: "fail",
      detail: "a firm of the group is missing from the firm table",
    });
  });
});

describe("shared and virtual offices are left out of client estimates", () => {
  const shared = (firm_id: string, value: boolean) =>
    fact(firm_id, FACT.sharedOffice, { shared: value });

  it("passes when no firm at a shared office has an estimate", async () => {
    const result = await run({
      fact: [shared("1", true), shared("2", false), fact("2", FACT.estClients, 30)],
    });
    expect(result("shared_offices")).toMatchObject({
      status: "pass",
      detail: "1 of 2 firms are at a shared or virtual office; none of them has a client estimate.",
    });
  });

  it("fails when one has, and a removed estimate does not count", async () => {
    const result = await run({
      fact: [
        shared("1", true),
        fact("1", FACT.estClients, 30),
        fact("1", FACT.estClientsInSectors, {}, { removed_at: "2026-03-02T09:00:00Z" }),
      ],
    });
    expect(result("shared_offices")).toMatchObject({
      status: "fail",
      detail:
        "Firms at a shared or virtual office have a client estimate: estimate.clients of firm 1",
    });
  });

  it("is not run before any address was checked", async () => {
    expect((await run({}))("shared_offices").status).toBe("not_run");
  });
});

describe("no city, postcode district or firm name is written in the code", () => {
  const saved = (): Tables => ({
    search_run: [{ id: "r1", city_key: "qqtown", city_label: "Qqtown" }],
    pool_member: [{ city_key: "yyville", firm_id: "1" }],
    firm: [
      firm("1"),
      firm("T", { company_number: "TEST0001", name: "Zzonlyintests accountants" }),
      firm("M", { name: "Google Maps listing" }),
    ],
    firm_office: [
      { id: "o1", firm_id: "1", postcode: "QQ9 1AA" },
      { id: "o2", firm_id: "1", postcode: "yy12zz" },
      { id: "o3", firm_id: "T", postcode: "TT1 1TT" },
    ],
  });
  const code = (text: string) => repo({ "src/a.ts": text, "package.json": "{}" });

  it("passes on clean code and says what it looked for", async () => {
    const result = await run(saved());
    expect(result("no_place_in_code")).toMatchObject({
      status: "pass",
      detail: expect.stringContaining("2 saved city names, 2 postcode districts and 1 firm names"),
    });
  });

  it.each([
    ["a searched city", "const start = 'QQTOWN';", "a saved city name in src/a.ts line 1"],
    ["a city of the pool", "\n// yyville first", "a saved city name in src/a.ts line 2"],
    ["a firm name", "const n = 'qqmadeup 1 accountants';", "a saved firm name in src/a.ts line 1"],
    ["a postcode district", "const p = 'QQ9 2BB';", "a saved postcode district in src/a.ts line 1"],
    [
      "the district of a postcode saved without a space",
      "const p = 'YY1';",
      "a saved postcode district in src/a.ts line 1",
    ],
  ])("fails when the code holds %s", async (_what, text, detail) => {
    expect((await run(saved(), { root: code(text) }))("no_place_in_code")).toMatchObject({
      status: "fail",
      detail: `Found in code: ${detail}`,
    });
  });

  it("does not look for the made-up firms of the tests, their postcodes, or the stand-in label of a map listing", async () => {
    const result = await run(saved(), {
      root: code("const a = 'Zzonlyintests accountants in TT1'; const b = 'Google Maps listing';"),
    });
    expect(result("no_place_in_code").status).toBe("pass");
  });

  it("is not run when nothing is saved yet, or when the code is not where the app runs", async () => {
    expect((await run({}))("no_place_in_code").status).toBe("not_run");
    const result = await run(saved(), { root: repo({ "other/a.ts": "x" }) });
    expect(result("no_place_in_code")).toMatchObject({
      status: "not_run",
      detail: expect.stringContaining("Run the checks script from the repo"),
    });
    expect(result("no_phone_or_email").status).toBe("not_run");
  });
});

describe("nothing in the app can phone, email or message anyone", () => {
  it("passes on clean code", async () => {
    expect((await run({}))("no_phone_or_email")).toMatchObject({
      status: "pass",
      detail: expect.stringContaining("1 code files and the list of installed libraries searched"),
    });
  });

  it("fails on a link that opens the phone app, and on an installed mail library", async () => {
    const link = repo({
      "src/a.tsx": `<a href="${"tel"}${":"}0000">call</a>`,
      "package.json": "{}",
    });
    expect((await run({}, { root: link }))("no_phone_or_email")).toMatchObject({
      status: "fail",
      detail: "Found: a link that opens a phone, mail or message app in src/a.tsx line 1",
    });
    const library = repo({
      "src/a.ts": "export {};",
      "package.json": '{"dependencies":{"nodemailer":"1"}}',
    });
    expect((await run({}, { root: library }))("no_phone_or_email")).toMatchObject({
      status: "fail",
      detail: "Found: a mail or message library (nodemailer) in package.json",
    });
  });
});

describe("no firm is in two lists, and no do-not-contact firm can be called", () => {
  const member = (firm_id: string, group_id: string, is_demo = false) => ({
    firm_id,
    group_id,
    firm_group: { is_demo },
  });

  it("passes when each firm has one place", async () => {
    const result = await run({
      group_member: [member("1", "g1"), member("2", "g1"), member("1", "demo", true)],
      firm: [firm("1"), firm("2")],
    });
    expect(result("no_double_contact")).toMatchObject({
      status: "pass",
      detail: expect.stringContaining("2 places in real groups"),
    });
  });

  it("fails when a firm is in two real lists", async () => {
    const result = await run({
      group_member: [member("1", "g1"), member("1", "g2"), member("2", "g1")],
      firm: [firm("1"), firm("2")],
    });
    expect(result("no_double_contact")).toMatchObject({
      status: "fail",
      detail: "firm 1 is in 2 groups",
    });
  });

  it.each([
    ["company number", { company_number: "00000001", google_place_id: null, website_domain: null }],
    ["map listing", { company_number: null, google_place_id: "place-1", website_domain: null }],
    [
      "website",
      { company_number: null, google_place_id: null, website_domain: "one.example.test" },
    ],
  ])(
    "fails when a firm on the do-not-contact list by %s can still be called",
    async (_what, entry) => {
      const tables: Tables = {
        group_member: [member("1", "g1"), member("2", "g1")],
        firm: [
          firm("1", { google_place_id: "place-1", website_domain: "one.example.test" }),
          firm("2"),
        ],
        do_not_contact: [{ id: "d1", ...entry }],
        firm_status: [{ firm_id: "1", status: "call_back" }],
      };
      expect((await run(tables))("no_double_contact")).toMatchObject({
        status: "fail",
        detail: 'firm 1 is do-not-contact but still has status "call_back"',
      });
      tables.firm_status = [{ firm_id: "1", status: "do_not_contact" }];
      expect((await run(tables))("no_double_contact").status).toBe("pass");
      tables.firm_status = [];
      expect((await run(tables))("no_double_contact")).toMatchObject({
        status: "fail",
        detail: 'firm 1 is do-not-contact but still has status "new"',
      });
    },
  );
});

describe("no background work has been waiting for too long", () => {
  const check = async (work: Record<string, unknown>) =>
    (await run({}, {}, { ...NOTHING_WAITS, ...work }))("background_work_waiting");

  it("passes when nothing is waiting, also for a city without a list", async () => {
    group = null;
    expect(await check({})).toMatchObject({ status: "pass", detail: "Nothing is waiting." });
  });

  it.each([
    [240, "pass", "4 minutes"],
    [300, "pass", "5 minutes"],
    [301, "fail", "5 minutes"],
    [3600, "fail", "60 minutes"],
  ])("with the oldest item waiting %i seconds it is: %s", async (oldest_seconds, status, age) => {
    expect(await check({ waiting: 2, oldest_seconds, oldest_kind: "analyse" })).toMatchObject({
      status,
      detail: `The oldest item, the analysis of a transcript, has waited ${age}; 2 waiting in all.`,
    });
  });

  it("names what waits, and the analyses that were set aside, whether it passes or fails", async () => {
    expect((await check({ set_aside: 2 })).detail).toContain("2 analyses were set aside");
    const late = await check({
      waiting: 1,
      oldest_seconds: 900,
      oldest_kind: "suggest",
      set_aside: 1,
    });
    expect(late.status).toBe("fail");
    expect(late.detail).toContain("a check for suggestions");
    expect(late.detail).toContain("1 analysis was set aside after 3 failed attempts");
  });
});
