/**
 * How long the reads of the Firms page take: the 20 rows (as a sales lead), and "Number needed" below them.
 * Usage: yarn tsx --env-file=.env.development scripts/time-firms-page.ts [--delay 200]
 *
 * The local database is on the same machine, so it hides the waiting. `--delay` makes every request wait
 * that many ms first; 200 is a stand-in for the distance in production, not a measurement of it.
 * "Before": for "Number needed" the old reader, run now; for the rows the figures recorded on
 * 28 Dec 2026, before the reads were changed. "After": the median of three runs.
 * Local database only. Like the app, it adds the starting script and list rules when they are missing;
 * otherwise it only reads. Cities are numbered, never named.
 * Ends with an error when a time at 200 ms misses its target.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { db, must } from "../src/lib/db";
import { currentListRules, numberNeeded } from "../src/lib/pick";
import { numberNeededFrom } from "../src/lib/pick/phone";
import { getCities } from "../src/lib/queries/firms";
import { loadFirmsPage } from "../src/lib/queries/firms-page";
import { loadCandidatesByManyRequests } from "../tests/setup/pool-by-many-requests";

const TARGET_MS = { rows: 1500, needed: 2000 };
type Measured = { ms: number; requests: number };

/** Rows before the change, by added delay: the default city, then the second one. */
const ROWS_BEFORE: Record<number, Measured[]> = {
  0: [
    { ms: 77, requests: 22 },
    { ms: 73, requests: 21 },
  ],
  200: [
    { ms: 2941, requests: 22 },
    { ms: 2734, requests: 21 },
  ],
};

const counter = new AsyncLocalStorage<{ requests: number }>();

function delayRequests(delay: number): void {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const count = counter.getStore();
    if (count) count.requests++;
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    return realFetch(input, init);
  }) as typeof fetch;
}

async function measure(work: () => Promise<unknown>): Promise<Measured> {
  const count = { requests: 0 };
  const start = performance.now();
  await counter.run(count, work);
  return { ms: Math.round(performance.now() - start), requests: count.requests };
}

async function median(work: () => Promise<unknown>): Promise<Measured> {
  const runs = [await measure(work), await measure(work), await measure(work)];
  return runs.sort((a, b) => a.ms - b.ms)[1];
}

const show = (m: Measured | undefined) =>
  m ? `${(m.ms / 1000).toFixed(2)} s, ${m.requests} requests` : "not recorded for this delay";

async function main(): Promise<void> {
  const at = process.argv.indexOf("--delay");
  const delay = at === -1 ? 200 : Number(process.argv[at + 1]);
  if (!Number.isInteger(delay) || delay < 0) throw new Error("--delay must be a number of ms");
  const host = URL.parse(process.env.SUPABASE_URL ?? "")?.hostname ?? "";
  if (!["127.0.0.1", "localhost"].includes(host))
    throw new Error("SUPABASE_URL is not the local database. This script only runs against it.");

  const listed = new Set(
    (
      must(await db().from("firm_group").select("city_key").eq("is_demo", false)) as {
        city_key: string;
      }[]
    ).map((g) => g.city_key),
  );
  const cities = (await getCities()).filter(
    (c) => listed.has(c.cityKey) && !/^(zz-test-place-|zzaudit-)/.test(c.cityKey),
  );
  if (cities.length === 0) throw new Error("No saved city has a list: there is nothing to time.");

  delayRequests(delay);
  // Nothing was seeded in this process yet, as on a server that has just started.
  const firstEver = await measure(() => numberNeeded(cities[0].cityKey, 200));
  // The slow ones mostly wait, so the cities can go side by side. The new ones run one after another.
  const before = await Promise.all(
    cities.map(({ cityKey }) =>
      measure(async () => {
        const { rules } = await currentListRules();
        numberNeededFrom(await loadCandidatesByManyRequests(cityKey), rules, 200);
      }),
    ),
  );

  console.log(`${delay} ms added to every request`);
  const missed: string[] = [];
  const target = (what: string, ms: number, limit: number) => {
    if (delay === 200 && ms >= limit) missed.push(`${what}: ${ms} ms, target under ${limit} ms`);
  };
  for (const [i, { cityKey }] of cities.entries()) {
    // The first city is the default one: the address does not name it.
    const rows = await median(() => loadFirmsPage(i === 0 ? "" : cityKey, { simulation: true }));
    const needed = await median(() => numberNeeded(cityKey, 200));
    console.log(`city ${i + 1}`);
    console.log(`  rows           before (recorded) ${show(ROWS_BEFORE[delay]?.[i])}`);
    console.log(`                 after             ${show(rows)}`);
    console.log(`  number needed  before            ${show(before[i])}`);
    console.log(`                 after             ${show(needed)}`);
    target(`city ${i + 1}, rows`, rows.ms, TARGET_MS.rows);
    target(`city ${i + 1}, number needed`, needed.ms, TARGET_MS.needed);
  }
  console.log(`number needed of city 1 on a server that has just started: ${show(firstEver)}`);
  target("number needed on a new server", firstEver.ms, TARGET_MS.needed);
  if (missed.length > 0) throw new Error(`Too slow.\n${missed.join("\n")}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
