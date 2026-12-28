/**
 * The Firms page far from its database: how many requests it makes, how many of them wait for one
 * another, and that reading a city's pool in one request gives the same firms in the same order as the
 * old reader did (tests/setup/pool-by-many-requests.ts).
 * The real lists are only read. They are found by asking the database; no place or firm is named here,
 * and a difference is reported by the firm's database id.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, must } from "@/lib/db";
import { currentGroup, currentListRules, loadCandidates, numberNeeded } from "@/lib/pick";
import { numberNeededFrom, withSavedDecisions } from "@/lib/pick/phone";
import { checkAll, LIST_FACT_KEYS, type Candidate } from "@/lib/pick/rules";
import { testWorld } from "@/lib/pick/test-db";
import { ensureSeed } from "@/lib/playbook";
import { loadFirmsPage } from "@/lib/queries/firms-page";
import { ownerQuiet, ownerUpdate } from "./setup/owner";
import { loadCandidatesByManyRequests } from "./setup/pool-by-many-requests";
import { countRequests } from "./setup/request-rounds";

/** What the rules can see of a candidate, in a form that compares: facts of the keys they read, three fields each. */
function seen(candidate: Candidate) {
  const facts = [...candidate.facts.values()]
    .filter((f) => LIST_FACT_KEYS.includes(f.key))
    .map(({ key, status, value }) => ({ key, status, value }))
    .sort((a, b) => (a.key < b.key ? -1 : 1));
  return { ...candidate, facts };
}

const world = testWorld();
let practice: [string, string];
let duplicate: [string, string];
let contacted: string;
let noNumber: string;
let good: string;

beforeAll(async () => {
  await ensureSeed();
  practice = [
    await world.goodFirm({ size: "solo", estimate: 9 }),
    await world.goodFirm({ size: "solo", estimate: 3 }),
  ];
  for (const id of practice) {
    must(
      await db()
        .from("firm_office")
        .insert({
          firm_id: id,
          postcode: "ZZ99 9ZZ",
          address_key: `zz made-up row ${world.cityKey}`,
          source: "companies_house",
        }),
    );
    await world.fact(id, "ch.officers", [{ name: "PLACEHOLDER, Ada", role: "director" }]);
  }
  duplicate = [
    await world.goodFirm({ size: "small_team", estimate: 20 }),
    await world.goodFirm({ size: "small_team", estimate: 10 }),
  ];
  const [firm_a, firm_b] = [...duplicate].sort();
  must(
    await db()
      .from("firm_link")
      .insert({ firm_a, firm_b, matched_on: ["domain"] }),
  );
  contacted = await world.goodFirm({ size: "solo", estimate: 300 });
  ownerUpdate("firm_status", { status: "no_answer" }, { firm_id: contacted });
  noNumber = await world.goodFirm({ size: "solo", estimate: 50, phone: false });
  await world.fact(
    noNumber,
    "derived.callable",
    { via: "none" },
    { status: "not_found", source: "derived", sourceUrl: null },
  );
  good = await world.goodFirm({ size: "solo", estimate: 40, sectors: ["construction"] });
}, 30_000);

afterAll(() => world.cleanup());

describe("a made-up city", () => {
  it("one request reads what the many requests read", async () => {
    const now = await loadCandidates(world.cityKey);
    const before = await loadCandidatesByManyRequests(world.cityKey);
    expect(now).toHaveLength(7);
    expect(now.map(seen)).toEqual(before.map(seen));
    // The cases this city was made for are really there.
    const byId = new Map(now.map((c) => [c.firm.id, c]));
    expect(byId.get(practice[0])?.addressKeys).toEqual(byId.get(practice[1])?.addressKeys);
    expect(byId.get(duplicate[0])?.possibleSameAs).toEqual([duplicate[1]]);
    expect(byId.get(duplicate[1])?.possibleSameAs).toEqual([duplicate[0]]);
    expect(byId.get(contacted)?.status).toBe("no_answer");
  });

  it("'Number needed' takes at most 2 requests, and holds nothing that could be a number, an address or a date of birth", async () => {
    const { result, requests } = await countRequests(() => numberNeeded(world.cityKey, 200));
    expect(requests).toBeLessThanOrEqual(2);
    expect(result.map((n) => n.firmId)).toEqual([noNumber]);
    for (const firm of result)
      expect(Object.keys(firm).sort()).toEqual([
        "estimate",
        "firmId",
        "name",
        "reason",
        "sizeLabel",
      ]);
  });

  it("the rows of the default city, for a sales lead, need at most 6 rounds of requests", async () => {
    const { version } = await currentListRules();
    must(
      await db().rpc("create_group", {
        p_city_key: world.cityKey,
        p_seq: 1,
        p_rules_version: version,
        p_actor: "TEST Person",
        p_note: null,
        p_members: [{ firm_id: good, position: 1, slot: "solo", reason: "made-up" }],
      }),
    );
    try {
      // The city searched last is the default one.
      must(
        await db().from("search_run").insert({
          city_key: world.cityKey,
          city_label: "Zz Made-Up Place",
          started_by: "TEST Person",
          status: "done",
          step: "done",
          finished_at: new Date().toISOString(),
        }),
      );
      const page = await countRequests(() => loadFirmsPage("", { simulation: true }));
      expect(page.result).toMatchObject({ cityKey: world.cityKey, readError: null });
      expect(page.result.list?.rows.map((r) => r.firmId)).toEqual([good]);
      expect(page.result.simulation).toMatchObject({ total: 1, notStarted: 1 });
      // Planned: 5. One spare, so that a busy machine does not fail the test.
      expect(page.rounds).toBeLessThanOrEqual(6);
    } finally {
      ownerQuiet(`delete from public.search_run where city_key = '${world.cityKey}'`);
    }
  });
});

/** The places of the real lists. None in a database built fresh from the migrations, as in CI. */
async function realCities(): Promise<string[]> {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) return [];
  const rows = must(await db().from("firm_group").select("city_key").eq("is_demo", false)) as {
    city_key: string;
  }[];
  const keys = rows.map((r) => r.city_key).filter((key) => !/^(zz-test-place-|zzaudit-)/.test(key));
  return [...new Set(keys)].sort();
}
const cities = await realCities();

describe.skipIf(cities.length === 0)(
  cities.length === 0
    ? "the real lists (skipped: this database holds no real list, as a fresh one in CI)"
    : "the real lists",
  () => {
    it.each(cities.map((city, i) => ({ list: i + 1, city })))(
      "list $list: the same firms, in the same order, with the same verdicts as before",
      async ({ city }) => {
        const { rules } = await currentListRules();
        const [before, now] = [
          await loadCandidatesByManyRequests(city),
          await loadCandidates(city),
        ];
        expect(now.map((c) => c.firm.id)).toEqual(before.map((c) => c.firm.id));
        const verdicts = (pool: Candidate[]) => checkAll(withSavedDecisions(pool), rules);
        const verdictBefore = verdicts(before);
        const differ = [...verdicts(now)].filter(([id, why]) => verdictBefore.get(id) !== why);
        expect(differ.map(([id]) => id)).toEqual([]);

        const neededBefore = numberNeededFrom(before, rules, 200);
        const needed = await numberNeeded(city, 200);
        expect(needed.map((n) => n.firmId)).toEqual(neededBefore.map((n) => n.firmId));
        const changed = needed.filter(
          (n, i) => JSON.stringify(n) !== JSON.stringify(neededBefore[i]),
        );
        expect(changed.map((n) => n.firmId)).toEqual([]);
      },
      30_000,
    );

    it.each(cities.map((city, i) => ({ list: i + 1, city })))(
      "list $list: the page shows the members of the saved group, by position",
      async ({ city }) => {
        const [page, group] = [
          await loadFirmsPage(city, { simulation: false }),
          await currentGroup(city),
        ];
        expect(page.readError).toBeNull();
        expect(page.simulation).toBeNull();
        expect(page.list?.rows.map((r) => [r.position, r.firmId])).toEqual(
          group!.members.map((m) => [m.position, m.firmId]),
        );
      },
    );
  },
);
