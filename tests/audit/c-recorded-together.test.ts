/**
 * C. What must be recorded together is saved together or not at all.
 * Starting a call, saving a result, creating a group and saving what was read from a website are each
 * ONE database function, so one transaction. Each test makes the function fail at its LAST statement
 * and checks that the earlier statements left nothing behind.
 *
 * The search, on the other hand, writes with several separate statements from TypeScript. Those are
 * not one transaction. The last test keeps the list of them, so a new one cannot appear unnoticed.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { db, must } from "@/lib/db";
import { APP_ROOT, makeWorld, type World } from "./helpers";

let world: World;
beforeAll(async () => {
  world = await makeWorld();
});
afterAll(() => world.cleanup());

const count = async (table: string, column: string, value: string) => {
  const { count: n, error } = await db()
    .from(table)
    .select("*", { count: "exact", head: true })
    .eq(column, value);
  if (error) throw new Error(error.message);
  return n ?? 0;
};

describe("C. one action, one transaction", () => {
  it("start_call that fails at the call row leaves no reservation, no profile and no history", async () => {
    const firm = await world.firm({ label: "Atomic Start" });
    // Script version 0 does not exist. The function has by then reserved the firm and saved the profile.
    const res = await world.startCall(firm.id, "ZZAUDIT Person A", { scriptVersion: -987654 });
    expect(res.error).not.toBeNull();
    expect(await world.status(firm.id)).toMatchObject({
      status: "new",
      reserved_by: null,
      reserved_until: null,
    });
    expect(await count("firm_profile_snapshot", "firm_id", firm.id)).toBe(0);
    expect(await count("status_change", "firm_id", firm.id)).toBe(0);
    expect(await count("sales_call", "firm_id", firm.id)).toBe(0);
  });

  it("start_call saves reservation, call, history and first-contact profile in the same step", async () => {
    const firm = await world.firm({ label: "Atomic Start Ok" });
    const res = await world.startCall(firm.id, "ZZAUDIT Person A");
    expect(res.error).toBeNull();
    expect((await world.status(firm.id)).reserved_by).toBe("ZZAUDIT Person A");
    expect(await count("firm_profile_snapshot", "firm_id", firm.id)).toBe(1);
    const call = must(
      await db()
        .from("sales_call")
        .select("script_version, started_at, actor")
        .eq("id", res.data as string)
        .single(),
    ) as { script_version: number; actor: string };
    expect(call).toMatchObject({ script_version: world.scriptVersion, actor: "ZZAUDIT Person A" });
    const changes = must(
      await db().from("status_change").select("event, call_id, actor").eq("firm_id", firm.id),
    ) as unknown[];
    expect(changes).toEqual([
      { event: "call_started", call_id: res.data, actor: "ZZAUDIT Person A" },
    ]);
  });

  it("record_result that fails at the firm status leaves the call open and writes no history", async () => {
    const firm = await world.firm({ label: "Atomic Result" });
    const call = await world.startCall(firm.id, "ZZAUDIT Person A");
    // "not_recorded" is allowed on the call row but not as a firm status: the function fails at its third statement.
    const res = await world.saveResult(call.data as string, "ZZAUDIT Person A", "not_recorded");
    expect(res.error).not.toBeNull();
    const row = must(
      await db()
        .from("sales_call")
        .select("result, ended_at")
        .eq("id", call.data as string)
        .single(),
    ) as { result: string | null; ended_at: string | null };
    expect(row).toEqual({ result: null, ended_at: null });
    expect((await world.status(firm.id)).status).toBe("new");
    expect(await count("status_change", "firm_id", firm.id)).toBe(1); // only "call_started"
  });

  it("record_result saves result, end time, status and history together", async () => {
    const firm = await world.firm({ label: "Atomic Result Ok" });
    const call = await world.startCall(firm.id, "ZZAUDIT Person A");
    expect(
      (
        await world.saveResult(call.data as string, "ZZAUDIT Person A", "not_interested", {
          p_not_interested_reason: "no_time",
        })
      ).error,
    ).toBeNull();
    const row = must(
      await db()
        .from("sales_call")
        .select("result, started_at, ended_at, script_version")
        .eq("id", call.data as string)
        .single(),
    ) as { result: string; started_at: string; ended_at: string; script_version: number };
    expect(row.result).toBe("not_interested");
    expect(new Date(row.ended_at).getTime()).toBeGreaterThanOrEqual(
      new Date(row.started_at).getTime(),
    );
    expect(await world.status(firm.id)).toMatchObject({
      status: "not_interested",
      reserved_by: null,
    });
    const last = must(
      await db()
        .from("status_change")
        .select("from_status, to_status, event, call_id")
        .eq("firm_id", firm.id)
        .eq("event", "result_saved"),
    ) as unknown[];
    expect(last).toEqual([
      {
        from_status: "new",
        to_status: "not_interested",
        event: "result_saved",
        call_id: call.data,
      },
    ]);
  });

  it("create_group that fails at a member leaves no group", async () => {
    const [a, b] = [
      await world.firm({ label: "Atomic Group" }),
      await world.firm({ label: "Atomic Group" }),
    ];
    const city = `${world.cityKey}-atomic`;
    const rules = must(
      await db()
        .from("list_rules_version")
        .select("version")
        .order("version", { ascending: false })
        .limit(1)
        .single(),
    ) as { version: number };
    const res = await db().rpc("create_group", {
      p_city_key: city,
      p_seq: 1,
      p_rules_version: rules.version,
      p_actor: "ZZAUDIT Person A",
      p_note: null,
      // Two firms on the same place: the second member row is refused, after the group row was written.
      p_members: [a, b].map((f) => ({
        firm_id: f.id,
        position: 1,
        slot: "solo",
        reason: "made-up",
      })),
    });
    expect(res.error).not.toBeNull();
    expect(await count("firm_group", "city_key", city)).toBe(0);
    expect(await count("group_member", "firm_id", a.id)).toBe(0);
  });

  it("saving a website reading that fails at the size label keeps the old facts as they were", async () => {
    const firm = await world.firm({ label: "Atomic Facts" });
    const page = must(
      await db()
        .from("page_snapshot")
        .insert({
          firm_id: firm.id,
          url: "https://made-up.example/",
          content_text: "We are a made-up accounting practice.",
          content_hash: "x",
        })
        .select("id")
        .single(),
    ) as { id: string };
    const fact = (value: boolean) => ({
      key: "web.is_accounting_practice",
      status: "found",
      value,
      source_url: "https://made-up.example/",
      quote: "We are a made-up accounting practice.",
      page_snapshot_id: page.id,
      fetched_at: new Date().toISOString(),
    });
    must(
      await db().rpc("save_extraction", {
        p_firm_id: firm.id,
        p_facts: [fact(true)],
        p_size_label: "solo",
        p_size_basis: null,
        p_practice_name: null,
      }),
    );
    // "huge" is not a size label: the function has by then replaced the fact.
    const res = await db().rpc("save_extraction", {
      p_firm_id: firm.id,
      p_facts: [fact(false)],
      p_size_label: "huge",
      p_size_basis: null,
      p_practice_name: null,
    });
    expect(res.error).not.toBeNull();
    const facts = must(
      await db()
        .from("fact")
        .select("value, superseded_at")
        .eq("firm_id", firm.id)
        .eq("key", "web.is_accounting_practice"),
    ) as { value: boolean; superseded_at: string | null }[];
    expect(facts).toEqual([{ value: true, superseded_at: null }]);
  });
});

// ---- the writes that are NOT one transaction ------------------------------------------------

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(name) && !/\.test\.ts$/.test(name) && name !== "test-db.ts" ? [full] : [];
  });
}
/** Every place the app writes a table directly (not through a database function), outside src/lib/learning. */
function directWrites(): { file: string; table: string; op: string }[] {
  const src = path.join(APP_ROOT, "src");
  return sourceFiles(src)
    .filter((file) => !file.includes(`${path.sep}learning${path.sep}`))
    .flatMap((file) =>
      [
        ...readFileSync(file, "utf8").matchAll(
          /\.from\("([a-z_]+)"\)\s*\.(insert|update|upsert|delete)\(/g,
        ),
      ].map((m) => ({
        file: path.relative(src, file),
        table: m[1],
        op: m[2],
      })),
    );
}

describe("C. writes made statement by statement from TypeScript", () => {
  it("no status, call, history, profile, do-not-contact or group row is ever written outside a database function", () => {
    const workflow = [
      "firm_status",
      "sales_call",
      "status_change",
      "firm_profile_snapshot",
      "do_not_contact",
      "firm_group",
      "group_member",
    ];
    expect(directWrites().filter((w) => workflow.includes(w.table))).toEqual([]);
  });

  /**
   * The inventory on the day of the audit (28 Dec 2026). All of it is the facts side: search, website
   * reading, seed. None of these paths is a transaction; each is safe to run again, and the search
   * moves its cursor only after the writes of a page, so a stop is repaired by the next run.
   * If this test fails, a direct write was added or removed: decide whether it must be recorded
   * together with something else (then it belongs in a database function) and update the list.
   */
  it("the files that write tables directly are the known ones", () => {
    const tablesPerFile: Record<string, string[]> = {};
    for (const w of directWrites())
      tablesPerFile[w.file] = [...new Set([...(tablesPerFile[w.file] ?? []), w.table])].sort();
    expect(tablesPerFile).toEqual({
      "lib/playbook/index.ts": ["list_rules_version"], // seed of the list rules; the script is seeded through a database function
      "lib/checks/index.ts": ["fact"], // marks one fact as removed
      "lib/search/engine.ts": ["search_run"], // search progress, guarded by the lease owner
      "lib/search/index.ts": ["search_run"], // new search run, guarded by the unique index
      "lib/search/store.ts": ["firm", "firm_office", "pool_member"], // office is deleted, then inserted
      "lib/search/steps.ts": [
        "fact",
        "firm",
        "firm_link",
        "firm_office",
        "page_snapshot",
        "website_lookup",
      ], // listings, websites, links, lookups
      "lib/extract/index.ts": ["page_snapshot"], // saved pages, before the model is asked
    });
  });

  /**
   * WEAK, not automated (it needs the process to die between two statements).
   * 1. src/lib/search/store.ts saveCompanies: the registered office is DELETED and then inserted again,
   *    as two statements. Kill the search between them (or let the second fail): the firm has no office.
   *    Until that results page is read again it has no client estimate basis and no address for the
   *    "same practice" rule, so refreshPracticeKeys would drop its practice key.
   *    Fix (SQL): one function `save_companies(jsonb)` doing firm + office + pool + facts.
   * 2. src/lib/search/steps.ts keepProvenSite: pages, proof facts, website address and "unread site"
   *    flag are five statements. Die after the pages: the firm has pages but no website address, and the
   *    search then skips it both when looking for websites (it "has pages") and when reading them.
   *    Fix (SQL): one function, or make the website step also pick up firms that have pages but no address.
   * 3. src/lib/pick/practice-keys.ts: keys are saved 100 firms at a time. Die between two parts: some
   *    practices have the new key and some the old one. Fix: one call for all firms.
   * 4. src/lib/playbook/index.ts correctStartingScript: reads "no call uses version 1", then rewrites
   *    the text of version 1. A call started between the two keeps pointing at a text it never showed.
   *    Fix (SQL): do the check and the update in one statement (`update ... where not exists (call)`).
   */
  test.todo(
    "a search that dies between two of its statements leaves no half-saved firm (reproduction in the comment)",
  );
});
