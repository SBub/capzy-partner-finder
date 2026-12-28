/**
 * G. Never run two searches for one city at once, never lose where a search was, and never let a
 * search change what a salesperson did (statuses, calls, lists).
 *
 * Enforced in the database: a unique index allows one "running" search per city; claim_search_run
 * hands the search to one worker for 90 seconds (a lease); every progress write is conditional on
 * still holding that lease.
 * No real search is started here: the steps are made-up functions, and no outside service is called.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { db, must } from "@/lib/db";
import { cityKey, startSearch } from "@/lib/search";
import { runSteps, type Step } from "@/lib/search/engine";
import { APP_ROOT, makeWorld, together, type World } from "./helpers";

let world: World;
let n = 0;
const newCity = () => `${world.cityKey}-${n++}`;
beforeAll(async () => {
  world = await makeWorld();
});
afterAll(() => world.cleanup());

const runsOf = async (city: string) =>
  must(await db().from("search_run").select("id, status").eq("city_key", cityKey(city))) as {
    id: string;
    status: string;
  }[];

describe("G. one search per city", () => {
  /**
   * 30 rounds, 4 starts per round at the same moment, each round a new made-up city.
   * Why 30 x 4: all four see "no search yet", so without the unique index nearly every round would
   * end with several running searches.
   */
  it("four people start the same city at once: one search, 30 times in a row", async () => {
    const counts: number[] = [];
    for (let round = 0; round < 30; round++) {
      const city = newCity();
      const results = await together(4, (i) =>
        startSearch(i % 2 ? city.toUpperCase() : `  ${city} `, `ZZAUDIT Person ${i}`),
      );
      expect(new Set(results.map((r) => r.runId)).size).toBe(1);
      expect(results.filter((r) => !r.alreadyRunning)).toHaveLength(1);
      counts.push((await runsOf(city)).filter((r) => r.status === "running").length);
    }
    expect(counts).toEqual(Array(30).fill(1));
  }, 120_000);

  /**
   * 50 rounds, 4 workers asking for the same search at the same moment (two browser tabs, the script,
   * a retry). Why 50 x 4: the claim is one conditional UPDATE; 200 claims are enough to see whether
   * two workers can ever both get it.
   */
  it("four workers ask for the same search at once: one gets it, 50 times in a row", async () => {
    const { runId } = await startSearch(newCity(), "ZZAUDIT Person A");
    const winners: number[] = [];
    for (let round = 0; round < 50; round++) {
      const claims = await together(4, () =>
        db().rpc("claim_search_run", { p_run_id: runId, p_owner: randomUUID(), p_seconds: 90 }),
      );
      winners.push(claims.filter((c) => Array.isArray(c.data) && c.data.length === 1).length);
      must(
        await db()
          .from("search_run")
          .update({ lease_owner: null, lease_until: null })
          .eq("id", runId),
      ); // our own made-up run
    }
    expect(winners).toEqual(Array(50).fill(1));
  }, 120_000);

  it("a search that stopped continues from the saved place, in the same or another process", async () => {
    const { runId } = await startSearch(newCity(), "ZZAUDIT Person A");
    const seen: number[] = [];
    const counting: Step = async (ctx) => {
      const p = ctx.p as { page?: number };
      p.page = (p.page ?? 0) + 1;
      seen.push(p.page);
      await ctx.save(`page ${p.page}`);
      return p.page >= 3 ? "next" : "more";
    };
    await runSteps([["start", counting]], runId, 5000);
    // "Another process": nothing is kept in memory between calls, the place comes from the row.
    const saved = must(
      await db().from("search_run").select("progress, lease_owner").eq("id", runId).single(),
    ) as { progress: { page: number }; lease_owner: string | null };
    expect(saved.progress.page).toBe(1);
    expect(saved.lease_owner).toBeNull();
    await runSteps([["start", counting]], runId, 5000);
    const done = await runSteps([["start", counting]], runId, 5000);
    expect(seen).toEqual([1, 2, 3]);
    expect(done.status).toBe("done");
  });

  it("a worker that died is replaced when its 90 seconds run out, and its late progress write is refused", async () => {
    const { runId } = await startSearch(newCity(), "ZZAUDIT Person A");
    const dead = randomUUID();
    const taken = must(
      await db().rpc("claim_search_run", { p_run_id: runId, p_owner: dead, p_seconds: 90 }),
    ) as { lease_until: string }[];
    const seconds = (new Date(taken[0].lease_until).getTime() - Date.now()) / 1000;
    expect(seconds).toBeGreaterThan(80);
    expect(seconds).toBeLessThan(100);

    // While the first worker holds it, a second one does nothing.
    let entered = 0;
    const step: Step = async (ctx) => (entered++, await ctx.save("taken over"), "more");
    await runSteps([["start", step]], runId, 5000);
    expect(entered).toBe(0);

    // The 90 seconds pass (moved back by hand on our own made-up run).
    must(
      await db()
        .from("search_run")
        .update({ lease_until: new Date(Date.now() - 1000).toISOString() })
        .eq("id", runId),
    );
    const lease = async () =>
      must(
        await db().from("search_run").select("lease_owner, progress").eq("id", runId).single(),
      ) as { lease_owner: string | null; progress: { text?: string } };
    let duringTakeover: string | null = null;
    await runSteps(
      [
        [
          "start",
          async (ctx) => {
            duringTakeover = (await lease()).lease_owner;
            return step(ctx);
          },
        ],
      ],
      runId,
      5000,
    );
    expect(entered).toBe(1);
    expect(duringTakeover).not.toBeNull();
    expect(duringTakeover).not.toBe(dead);

    // The dead worker wakes up and writes its progress the way the engine does: nothing is written.
    const late = must(
      await db()
        .from("search_run")
        .update({ progress: { text: "old worker" } })
        .eq("id", runId)
        .eq("lease_owner", dead)
        .select("id"),
    ) as unknown[];
    expect(late).toHaveLength(0);
    expect((await lease()).progress.text).toBe("taken over");
  });
});

describe("G. a repeated search changes facts only", () => {
  it("the search code never names the tables of statuses, calls, history, lists or do-not-contact", () => {
    const dir = path.join(APP_ROOT, "src/lib/search");
    const words =
      /\b(firm_status|sales_call|status_change|firm_profile_snapshot|firm_group|group_member|do_not_contact|start_call|record_result|create_group)\b/;
    const hits = readdirSync(dir)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .flatMap((f) =>
        readFileSync(path.join(dir, f), "utf8")
          .split("\n")
          .map((line, i) => ({ f, i: i + 1, line })),
      )
      .filter((l) => words.test(l.line) && !/^\s*(\/\/|\*|\/\*)/.test(l.line))
      .map((l) => `${l.f}:${l.i}`);
    expect(hits).toEqual([]);
  });

  it("finding a firm again keeps its status, its call, its history and its place in a list", async () => {
    const firm = await world.firm({ label: "Found Again" });
    const rules = must(
      await db()
        .from("list_rules_version")
        .select("version")
        .order("version", { ascending: false })
        .limit(1)
        .single(),
    ) as { version: number };
    must(
      await db().rpc("create_group", {
        p_city_key: `${world.cityKey}-again`,
        p_seq: 1,
        p_rules_version: rules.version,
        p_actor: "ZZAUDIT Person A",
        p_note: null,
        p_members: [{ firm_id: firm.id, position: 1, slot: "solo", reason: "made-up" }],
      }),
    );
    const call = await world.startCall(firm.id, "ZZAUDIT Person A");
    must(
      await world.saveResult(call.data as string, "ZZAUDIT Person A", "call_back", {
        p_callback_at: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    );
    const read = async () => ({
      status: must(
        await db()
          .from("firm_status")
          .select("status, callback_at, callback_owner, reserved_by")
          .eq("firm_id", firm.id)
          .single(),
      ),
      calls: must(
        await db().from("sales_call").select("id, result, ended_at").eq("firm_id", firm.id),
      ),
      history: must(
        await db().from("status_change").select("id").eq("firm_id", firm.id).order("id"),
      ),
      member: must(
        await db().from("group_member").select("group_id, position").eq("firm_id", firm.id),
      ),
    });
    const before = await read();

    // The same statement the search uses when it meets a known company again (src/lib/search/store.ts saveCompanies).
    const again = must(
      await db()
        .from("firm")
        .upsert(
          [
            {
              name: "Audit Test Found Again Renamed",
              company_number: firm.companyNumber,
              legal_form: "ltd",
            },
          ],
          { onConflict: "company_number" },
        )
        .select("id"),
    ) as { id: string }[];
    expect(again[0].id).toBe(firm.id); // same row, not a second firm
    must(
      await db()
        .from("firm_office")
        .delete()
        .eq("firm_id", firm.id)
        .eq("source", "companies_house"),
    );
    must(
      await db()
        .from("pool_member")
        .upsert([{ city_key: `${world.cityKey}-again`, firm_id: firm.id }], {
          onConflict: "city_key,firm_id",
        }),
    );
    expect(await read()).toEqual(before);
  });
});

describe("G. what is not guaranteed", () => {
  /**
   * WEAK. Reproduction: start a search in the browser, then close the tab. The search is advanced only
   * by requests from the open page (src/app/api/search/step/route.ts) or by scripts/search.ts; there is
   * no background worker. The row stays "running" for ever, and nobody else is told it stopped: on the
   * day of the audit one real search had been "running" with no worker for hours.
   * For a salesperson: the city looks "being searched" until someone opens its page again.
   * Fix (code): show "paused, press Continue" when status is running and heartbeat_at is older than
   * two minutes; or drive the search from a scheduled job instead of the page.
   */
  test.todo("a search whose browser tab was closed finishes without anyone opening the page again");

  /**
   * WEAK. The pause between Companies House requests is kept in the memory of one process
   * (src/lib/sources/companies-house.ts chPacer). Two processes (two server instances, or the page plus
   * the script, each on a different city) each keep their own pace, so together they send twice as
   * fast. The service then answers 429, which the code handles by pausing the search (no data is lost).
   * Fix: keep "next allowed request time" per service in one database row and claim it with an UPDATE.
   */
  test.todo("two processes searching two cities together stay under the request limit of a source");

  /**
   * WEAK, by reading. Only progress writes check the lease. A worker that was frozen for more than 90
   * seconds and wakes up still writes the firms and facts of the page it was working on, while the new
   * worker writes the same page. The writes are upserts of the same rows, so the result is the same
   * rows written twice, except saveCompanies, which deletes and re-inserts offices (see C).
   */
  test.todo("a worker that lost its lease writes no more firms or facts");
});
