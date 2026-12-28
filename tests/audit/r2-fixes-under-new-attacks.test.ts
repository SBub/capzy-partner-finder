/**
 * Second audit round, part 1: the fixes of the first round, attacked in new ways.
 *
 * Everything here uses made-up firms (company numbers ZZAUDIT..., names "Audit Test ...") and made-up
 * people ("ZZAUDIT ..."). Rows that the app's role cannot delete are removed after the run by the
 * owner-level purge (scripts/test-purge.sh). A gap that is still open is written as `test.fails`,
 * with how to reproduce it and a proposed fix in the comment above it.
 */
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";
import { db, must } from "@/lib/db";
import { groupPractices, peopleKeys } from "@/lib/pick/practice";
import {
  HAS_PSQL,
  inOwnSession,
  inRolledBackSession,
  makeWorld,
  marker,
  tagged,
  together,
  type World,
} from "./helpers";
import { ownerInsert } from "../setup/owner";

let world: World;
beforeAll(async () => {
  world = await makeWorld();
});
afterAll(() => world.cleanup());

const A = "ZZAUDIT Person A";
const B = "ZZAUDIT Person B";
const message = (r: { error: { message: string } | null }) => r.error?.message ?? "";

/** Gives firms one office address and, per firm, the people listed for it. */
async function officeAndPeople(address: string, people: Record<string, string[]>): Promise<void> {
  const ids = Object.keys(people);
  must(
    await db()
      .from("firm_office")
      .insert(
        ids.map((firm_id) => ({
          firm_id,
          postcode: "ZZAUDIT",
          address_key: address,
          source: "companies_house",
        })),
      ),
  );
  must(
    await db()
      .from("fact")
      .insert(
        ids.map((firm_id) => ({
          firm_id,
          key: "ch.officers",
          status: "found",
          value: people[firm_id].map((name) => ({ name, role: "director" })),
          source: "companies_house",
          source_url: "https://registry.example/made-up",
          fetched_at: new Date().toISOString(),
        })),
      ),
  );
}

const practiceOf = async (firmId: string): Promise<string[]> =>
  (must(await db().rpc("practice_firms", { p_firm_id: firmId })) as string[]).slice().sort();

describe("practice lock: two people, two sisters, the same instant", () => {
  /**
   * 40 rounds. In every round two sessions press Call at once, each on a different sister; in even
   * rounds person A takes the first sister, in odd rounds the second, so both lock orders happen.
   * The sisters carry no saved practice key: the database has to work the practice out itself.
   */
  it("exactly one call per round, never a deadlock, in both orders, 40 rounds", async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < 40; round++) {
      const [one, two] = await world.sisters({ keyed: false });
      const order = round % 2 === 0 ? [one.id, two.id] : [two.id, one.id];
      const results = await together(2, (i) => world.startCall(order[i], i === 0 ? A : B));
      const started = results.filter((r) => !r.error).length;
      outcomes.push(`${started}:${results.map(message).join("|")}`);
    }
    expect(outcomes.filter((o) => !o.startsWith("1:"))).toEqual([]);
    expect(outcomes.filter((o) => /deadlock|could not serialize|timeout/i.test(o))).toEqual([]);
  }, 120_000);

  it("a chain (first and second share one director, second and third another) is one practice, in SQL and in TypeScript alike", async () => {
    const n = marker().toLowerCase();
    const [a, b, c] = [await world.firm(), await world.firm(), await world.firm()];
    const p1 = `ZZAUDIT, Chain One ${n.replace(/[0-9]/g, "x")}`;
    const p2 = `ZZAUDIT, Chain Two ${n.replace(/[0-9]/g, "x")}`;
    await officeAndPeople(`zzaudit-${n}|9 chain street`, {
      [a.id]: [p1],
      [b.id]: [p1, p2],
      [c.id]: [p2],
    });
    const all = [a.id, b.id, c.id].sort();
    for (const id of all) expect(await practiceOf(id)).toEqual(all);

    const facts = must(
      await db().from("fact").select("firm_id, key, status, value").in("firm_id", all),
    ) as { firm_id: string; key: string; status: string; value: unknown }[];
    const inTypeScript = groupPractices(
      all.map((id) => ({
        id,
        addressKeys: [`zzaudit-${n}|9 chain street`],
        people: peopleKeys(
          new Map(facts.filter((f) => f.firm_id === id).map((f) => [f.key, f as never])),
        ),
        sameAs: [],
      })),
    );
    for (const id of all) expect(inTypeScript.get(id)).toEqual(all);

    // The two ends of the chain, pressed at once: one call for the practice.
    const results = await together(2, (i) =>
      world.startCall(i === 0 ? a.id : c.id, i === 0 ? A : B),
    );
    expect(results.filter((r) => !r.error)).toHaveLength(1);
  });

  it("a made-up address shared by 300 firms with nobody in common: the practice of one is itself, and the answer comes quickly", async () => {
    const n = marker().toLowerCase();
    const rows = Array.from({ length: 300 }, () => {
      const m = marker();
      return { name: `Audit Test Crowd ${m}`, company_number: `ZZAUDIT${m}`, size_label: "solo" };
    });
    const made = must(await db().from("firm").insert(rows).select("id")) as { id: string }[];
    world.firmIds.push(...made.map((f) => f.id));
    must(
      await db()
        .from("firm_office")
        .insert(
          made.map((f) => ({
            firm_id: f.id,
            postcode: "ZZAUDIT",
            address_key: `zzaudit-${n}|1 crowded house`,
            source: "companies_house",
          })),
        ),
    );
    const before = Date.now();
    expect(await practiceOf(made[0].id)).toEqual([made[0].id]);
    const call = await world.startCall(made[0].id, A);
    expect(call.error).toBeNull();
    expect(Date.now() - before).toBeLessThan(3_000);
  });

  /**
   * WEAK. The lock is taken on the practice as it looks when the press arrives. If the practice
   * grows while a press is still inside its transaction, the second press sees a different practice,
   * takes a different lock, cannot see the first (uncommitted) reservation, and both calls start.
   *
   * Reproduction (one round is enough, it is not a matter of luck): two unrelated made-up firms;
   * the one pressed first has the larger database id (with the smaller id pressed first the two
   * presses share a lock and the second is refused, which was also seen).
   * Session 1 starts a call on the first and keeps its transaction open for 4 seconds. Meanwhile
   * a "these two are the same firm" decision is saved. Session 2 presses Call on the second firm.
   * Seen: both calls start; the practice has two open calls by two people.
   * In real use the window is the few milliseconds of start_call, and it needs a link, an office or
   * an officer fact to be saved in exactly that window, so this is unlikely, not impossible.
   *
   * Proposed fix (SQL): at the end of start_call, after the status row is written, compute
   * practice_firms again and raise if it differs from the set that was locked; or take one lock per
   * member firm id (sorted) instead of one for the smallest id, so that any two overlapping shapes
   * always share a lock.
   */
  test.skipIf(!HAS_PSQL)(
    "a practice that grows between one person's lock and write still gets only one call",
    async () => {
      // The firm that is pressed first is the one with the LARGER id: the lock is on the smallest
      // id of the practice, so only then do the two presses take different locks.
      const [second, first] = [await world.firm(), await world.firm()].sort((x, y) =>
        x.id < y.id ? -1 : 1,
      );
      const held = inOwnSession(
        `begin; select start_call('${first.id}','${A}',${world.scriptVersion},true,'agreed',true); select pg_sleep(4); commit;`,
      );
      // Wait until session 1 really is inside its transaction, holding the lock and sleeping.
      for (let i = 0; i < 40; i++) {
        const seen = inRolledBackSession(
          `select 'HOLDING ' || count(*) from pg_stat_activity where state = 'active' and query like '%pg_sleep(4)%' and pid <> pg_backend_pid();`,
          "postgres",
        );
        if (Number(tagged(seen, "HOLDING")[0]) >= 1) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      must(
        await db()
          .from("firm_link")
          .insert({
            firm_a: second.id,
            firm_b: first.id,
            matched_on: ["name"],
            state: "same",
            decided_by: "ZZAUDIT",
            decided_at: new Date().toISOString(),
          }),
      );
      const other = await world.startCall(second.id, B);
      await held;
      const open = must(
        await db()
          .from("sales_call")
          .select("id")
          .in("firm_id", [first.id, second.id])
          .is("ended_at", null),
      ) as { id: string }[];
      expect(other.error).not.toBeNull();
      expect(open).toHaveLength(1);
    },
    30_000,
  );
});

describe("call records: every path the app's role has", () => {
  it("closing one call twice at once, with two different results, 20 rounds: one result, one history row", async () => {
    for (let round = 0; round < 20; round++) {
      const firm = await world.firm();
      const call = await world.startCall(firm.id, A);
      const id = String(call.data);
      const results = await together(2, (i) =>
        world.saveResult(id, A, i === 0 ? "no_answer" : "not_interested", {
          p_not_interested_reason: "made-up",
        }),
      );
      expect(results.filter((r) => !r.error)).toHaveLength(1);
      const history = must(
        await db().from("status_change").select("id").eq("call_id", id).eq("event", "result_saved"),
      ) as { id: string }[];
      expect(history).toHaveLength(1);
    }
  }, 60_000);

  it("the recording answer given twice at once ('agreed' and 'refused'), 20 rounds: one answer, one history row", async () => {
    for (let round = 0; round < 20; round++) {
      const firm = await world.firm();
      const id = String(
        must(
          await db().rpc("start_call", {
            p_firm_id: firm.id,
            p_actor: A,
            p_script_version: world.scriptVersion,
            p_number_checked: true,
            p_recording: "not_asked",
            p_is_simulated: true,
          }),
        ),
      );
      const results = await together(2, (i) =>
        db().rpc("set_recording", {
          p_call_id: id,
          p_actor: A,
          p_answer: i === 0 ? "agreed" : "refused",
        }),
      );
      expect(results.filter((r) => !r.error)).toHaveLength(1);
      const history = must(
        await db()
          .from("status_change")
          .select("id")
          .eq("call_id", id)
          .eq("event", "recording_answered"),
      ) as { id: string }[];
      expect(history).toHaveLength(1);
    }
  }, 60_000);

  test.skipIf(!HAS_PSQL)(
    "a closed call refuses a change to every one of its columns, also through 'insert ... on conflict do update', and a delete",
    async () => {
      const firm = await world.firm();
      const id = String((await world.startCall(firm.id, A)).data);
      expect((await world.saveResult(id, A, "no_answer")).error).toBeNull();
      const columns: Record<string, string> = {
        firm_id: "gen_random_uuid()",
        actor: "'ZZAUDIT Other'",
        script_version: "script_version - 1",
        number_checked: "not number_checked",
        recording: "'refused'",
        is_simulated: "not is_simulated",
        started_at: "started_at - interval '1 day'",
        ended_at: "now()",
        result: "'joined'",
        main_doubt: "'x'",
        not_interested_reason: "'x'",
        notes: `'{"a":1}'`,
        auto_run: "not auto_run",
      };
      const sql = [
        ...Object.entries(columns).map(
          ([column, value]) => `update sales_call set ${column} = ${value} where id = '${id}';`,
        ),
        `insert into sales_call (id, firm_id, actor, script_version, number_checked, recording, is_simulated) values ('${id}','${firm.id}','${A}',${world.scriptVersion},true,'agreed',true) on conflict (id) do update set result = 'joined';`,
        `delete from sales_call where id = '${id}';`,
        `select 'LEFT ' || (select count(*) from sales_call where id = '${id}' and result = 'no_answer')::text;`,
      ].join("\n");
      const out = inRolledBackSession(sql);
      expect(tagged(out, "LEFT")).toEqual(["1"]);
      // 13 updates, the upsert and the delete: 15 refusals.
      expect(out.match(/ERROR:/g)?.length).toBe(15);
    },
  );

  /**
   * BROKEN (not closed by the fix). The guard on call records only looks at changes and deletes.
   * A NEW row is not checked at all: the app's role can write a finished, non-simulated call with
   * any result and any date for a firm that was never called, a history row with any text, and can
   * set a firm's status to "joined" with no call behind it. Day-one records can therefore still be
   * invented after the fact, only not edited.
   *
   * Reproduction: as the app's role, `insert into sales_call (..., is_simulated, started_at,
   * ended_at, result) values (..., false, now() - interval '10 days', ..., 'joined')` is accepted;
   * so is `insert into status_change (...)` and `update firm_status set status = 'joined'`.
   *
   * Proposed fix (SQL): revoke INSERT on sales_call and status_change and UPDATE on firm_status
   * from the app's role, and make start_call, record_result, set_recording and the other functions
   * that write them SECURITY DEFINER owned by a role that may (search_path pinned); or add BEFORE
   * INSERT triggers that refuse a row unless a transaction-local flag set by those functions is
   * present.
   */
  test.skipIf(!HAS_PSQL)(
    "a finished real call, a history row and a 'joined' status cannot be written without going through the call functions",
    async () => {
      const firm = await world.firm();
      const out = inRolledBackSession(
        [
          `insert into sales_call (firm_id, actor, script_version, number_checked, recording, is_simulated, started_at, ended_at, result) values ('${firm.id}','ZZAUDIT Forger',${world.scriptVersion},true,'agreed',false, now() - interval '10 days', now() - interval '10 days' + interval '5 minutes','joined');`,
          `insert into status_change (firm_id, from_status, to_status, event, actor) values ('${firm.id}','new','joined','result_saved','ZZAUDIT Forger');`,
          `insert into firm_status (firm_id, status) values ('${firm.id}','joined') on conflict (firm_id) do update set status = 'joined';`,
          `select 'CALLS ' || (select count(*) from sales_call where firm_id = '${firm.id}')::text;`,
          `select 'HISTORY ' || (select count(*) from status_change where firm_id = '${firm.id}')::text;`,
          `select 'STATUS ' || coalesce((select status from firm_status where firm_id = '${firm.id}'), 'none');`,
        ].join("\n"),
      );
      expect(tagged(out, "CALLS")).toEqual(["0"]);
      expect(tagged(out, "HISTORY")).toEqual(["0"]);
      expect(tagged(out, "STATUS")).not.toEqual(["joined"]);
    },
  );

  /**
   * WEAK. A new script version can be written by the app's role directly, with any number, any
   * text and any "approved by", without a suggestion and without a sales lead. The guard only
   * protects versions that exist. (Run on a made-up line; inside a rolled-back session.)
   *
   * Proposed fix: revoke INSERT on script_version from the app's role; versions are then made only
   * by approve_proposal and start_script_version_from_code, made SECURITY DEFINER with a pinned
   * search_path.
   */
  test.skipIf(!HAS_PSQL)(
    "a script version cannot be written directly, past the approval function",
    () => {
      const out = inRolledBackSession(
        [
          `insert into script_version (version, line, content, change_summary, approved_by) select -777000111, 'zzaudit-direct', content, 'made-up', 'nobody at all' from script_version order by version limit 1;`,
          `select 'MADE ' || (select count(*) from script_version where version = -777000111)::text;`,
        ].join("\n"),
      );
      expect(tagged(out, "MADE")).toEqual(["0"]);
    },
  );
});

describe("the reset door and what the app's role may do to the rules", () => {
  test.skipIf(!HAS_PSQL)(
    "the app's role cannot become the reset role, switch triggers off, add code to the database, or reset something that is not a list",
    () => {
      const out = inRolledBackSession(
        [
          "set local role capzy_simulation_reset;",
          "set local session_replication_role = replica;",
          "alter table sales_call disable trigger all;",
          "create function public.zz_audit_door() returns int language sql as 'select 1';",
          "create function capzy_private.zz_audit_door() returns int language sql as 'select 1';",
          "drop function capzy_private.reset_simulation(uuid);",
          "alter function capzy_private.reset_simulation(uuid) owner to service_role;",
          "select capzy_private.reset_simulation(gen_random_uuid());",
          "select 'ROLE ' || current_user;",
        ].join("\n"),
      );
      expect(out.match(/ERROR:/g)?.length).toBe(8);
      expect(tagged(out, "ROLE")).toEqual(["service_role"]);
    },
  );

  test.skipIf(!HAS_PSQL)(
    "every function that runs with its owner's rights has a pinned search_path, is not owned by a superuser, and cannot be run by the public roles",
    () => {
      const out = inRolledBackSession(
        `select 'FN ' || n.nspname || '.' || p.proname || ' owner=' || pg_get_userbyid(p.proowner)
                || ' pinned=' || coalesce((select bool_or(c like 'search_path=%') from unnest(p.proconfig) c), false)::text
                || ' super=' || (select rolsuper from pg_roles where oid = p.proowner)::text
                || ' anon=' || has_function_privilege('anon', p.oid, 'execute')::text
                || ' authenticated=' || has_function_privilege('authenticated', p.oid, 'execute')::text
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where p.prosecdef and n.nspname in ('public', 'capzy_private');`,
        "postgres",
      );
      const functions = tagged(out, "FN");
      expect(functions.length).toBeGreaterThanOrEqual(1);
      for (const line of functions)
        expect(line).toMatch(/pinned=true super=false anon=false authenticated=false$/);
    },
  );

  it("reset of a list leaves a real call, its history and its result alone, and removes the simulated call next to it", async () => {
    const [real, simulated] = [await world.firm(), await world.firm()];
    const realCall = String((await world.startCall(real.id, A, { simulated: false })).data);
    expect(
      (
        await world.saveResult(realCall, A, "not_interested", {
          p_not_interested_reason: "made-up",
        })
      ).error,
    ).toBeNull();
    const simCall = String((await world.startCall(simulated.id, A)).data);
    expect((await world.saveResult(simCall, A, "no_answer")).error).toBeNull();
    const rules = must(
      await db().from("list_rules_version").select("version").order("version").limit(1).single(),
    ) as { version: number };
    const group = ownerInsert<{ id: string }>("firm_group", {
      city_key: `${world.cityKey}-reset`,
      seq: 1,
      rules_version: rules.version,
      created_by: "ZZAUDIT",
      is_demo: true,
    })[0];
    ownerInsert(
      "group_member",
      [real.id, simulated.id].map((firm_id, i) => ({
        group_id: group.id,
        firm_id,
        position: i + 1,
        slot: "solo",
        reason: "made-up",
      })),
    );
    expect((await db().rpc("reset_simulation", { p_group_id: group.id })).error).toBeNull();
    const calls = must(
      await db().from("sales_call").select("id").in("id", [realCall, simCall]),
    ) as { id: string }[];
    expect(calls.map((c) => c.id)).toEqual([realCall]);
    expect((await world.status(real.id)).status).toBe("not_interested");
    expect((await world.status(simulated.id)).status).toBe("new");
    const history = must(await db().from("status_change").select("id").eq("call_id", realCall)) as {
      id: string;
    }[];
    expect(history.length).toBeGreaterThanOrEqual(2);
  });
});

describe("website facts: the quote check in the database", () => {
  const page = "We are a made-up practice. We help builders. Offices: 40\naccountants wanted.";
  let firmId: string;
  let otherFirmId: string;
  let pageId: string;
  const fact = (o: Record<string, unknown>) => ({
    firm_id: firmId,
    status: "found",
    source: "website",
    source_url: "https://zzaudit.example/",
    page_snapshot_id: pageId,
    fetched_at: new Date().toISOString(),
    ...o,
  });
  beforeAll(async () => {
    firmId = (await world.firm()).id;
    otherFirmId = (await world.firm()).id;
    pageId = (
      must(
        await db()
          .from("page_snapshot")
          .insert({
            firm_id: firmId,
            url: "https://zzaudit.example/",
            content_text: page,
            content_hash: "zzaudit",
          })
          .select("id")
          .single(),
      ) as { id: string }
    ).id;
  });

  it("refuses look-alikes: a zero-width character, a look-alike letter, different capitals, a quote from another firm's page (a no-break space counts as a space, by design)", async () => {
    const attempts = [
      "We help build\u200Bers.",
      "We help buildеrs.", // the "е" is Cyrillic
      "we help builders.",
    ];
    for (const [i, quote] of attempts.entries()) {
      const r = await db()
        .from("fact")
        .insert(fact({ key: `web.zzaudit_${i}`, value: true, quote }));
      expect(r.error?.message ?? `accepted: ${JSON.stringify(quote)}`).toMatch(/quote_not_on_page/);
    }
    const foreign = await db()
      .from("fact")
      .insert({
        ...fact({ key: "web.zzaudit_foreign", value: true, quote: "We help builders." }),
        firm_id: otherFirmId,
      });
    expect(foreign.error).not.toBeNull();
  });

  /**
   * WEAK. The quote is checked when the fact is written. Afterwards the saved page can be changed
   * (its words replaced, or the page handed to another firm) and the fact stays, now quoting
   * something its page does not say. Deleting the page is refused (foreign key), changing it is not.
   *
   * Proposed fix (SQL): a BEFORE UPDATE trigger on page_snapshot that refuses any change of
   * firm_id, url, content_text and content_hash (a page that was saved is a record; a new fetch is
   * a new row).
   */
  test("a saved page cannot be changed under a fact that quotes it", async () => {
    const own = (
      must(
        await db()
          .from("page_snapshot")
          .insert({
            firm_id: firmId,
            url: "https://zzaudit.example/a",
            content_text: page,
            content_hash: "zzaudit",
          })
          .select("id")
          .single(),
      ) as { id: string }
    ).id;
    must(
      await db()
        .from("fact")
        .insert({
          ...fact({ key: "web.zzaudit_later", value: true, quote: "We help builders." }),
          page_snapshot_id: own,
        }),
    );
    const changed = await db()
      .from("page_snapshot")
      .update({ content_text: "Other words entirely." })
      .eq("id", own);
    const moved = await db().from("page_snapshot").update({ firm_id: otherFirmId }).eq("id", own);
    expect(changed.error).not.toBeNull();
    expect(moved.error).not.toBeNull();
  });

  /**
   * WEAK. In a list-valued website fact (the sectors a firm serves) only the entries that carry a
   * quote are checked. An entry without a quote is accepted, so an unproven sector can be saved
   * next to a proven one and is shown with the same source. Also a quote of a single letter is
   * accepted as proof of anything, and the database does not tie the value to the quote.
   *
   * Proposed fix (SQL): in fact_website_quote_guard, for the website keys whose value is a list,
   * require every entry to have a quote and a page; and refuse quotes shorter than, say, 12
   * characters after squashing.
   */
  test("a website fact needs real proof for every entry: no entry without a quote, no one-letter quote", async () => {
    const unproven = await db()
      .from("fact")
      .insert(
        fact({
          key: "web.sectors",
          quote: "We help builders.",
          value: [
            { sector: "construction", quote: "We help builders.", page_snapshot_id: pageId },
            { sector: "retail" },
          ],
        }),
      );
    const oneLetter = await db()
      .from("fact")
      .insert(fact({ key: "web.zzaudit_short", value: true, quote: "e" }));
    expect(unproven.error).not.toBeNull();
    expect(oneLetter.error).not.toBeNull();
  });
});

describe("do not contact: new edges", () => {
  it("website_key reads the same site out of the usual ways of writing it", async () => {
    const same = [
      "HTTP://WWW.Zzaudit-Site.Example:8080/a?b",
      "zzaudit-site.example.",
      "www.zzaudit-site.example",
      " zzaudit-site.example ",
      "https://zzaudit-site.example#top",
    ];
    for (const text of same)
      expect(must(await db().rpc("website_key", { p_domain: text }))).toBe("zzaudit-site.example");
  });

  /**
   * WEAK (small). Three ways of writing a site give a wrong key: "//site/x" gives an empty key,
   * "https://name:word@site/" gives "name", and "site./" keeps its dot. Today no saved firm has
   * such a website (checked: every saved website is already in the plain form), so nothing leaks
   * now; the function is simply not complete.
   * Proposed fix: strip a leading "//", strip anything up to "@", strip the trailing dot after
   * cutting the path; return null instead of an empty key.
   */
  test.skipIf(!HAS_PSQL)("website_key also handles '//site', 'name:word@site' and 'site./'", () => {
    const out = inRolledBackSession(
      `select 'KEY ' || coalesce(nullif(website_key(x), ''), '(empty)') from unnest(array['//zzaudit-site.example/x','https://name:word@zzaudit-site.example/','zzaudit-site.example./']) x;`,
    );
    expect(tagged(out, "KEY")).toEqual(Array(3).fill("zzaudit-site.example"));
  });

  it("'do not contact' saved on one sister while another person presses Call on the other, 20 rounds: the press never gets through", async () => {
    for (let round = 0; round < 20; round++) {
      const [one, two] = await world.sisters({ keyed: false });
      const call = String((await world.startCall(one.id, A, { simulated: false })).data);
      const [saved, pressed] = await Promise.all([
        world.saveResult(call, A, "do_not_contact"),
        world.startCall(two.id, B, { simulated: false }),
      ]);
      expect(saved.error).toBeNull();
      expect(pressed.error).not.toBeNull();
      expect(message(await world.startCall(two.id, B, { simulated: false }))).toMatch(
        /do_not_contact/,
      );
    }
  }, 60_000);

  /**
   * WEAK (display only). When a firm becomes "do not contact", another saved firm that is not its
   * sister but has the same website (or the same registry number or map listing) is refused at the
   * press on Call, which is the part that matters. But its own status row still says "new", so
   * until someone presses Call it is shown as free to call.
   * Proposed fix (SQL): an AFTER INSERT trigger on do_not_contact that sets the status of every
   * firm matching the new row to do_not_contact (the same matching as is_do_not_contact), with a
   * history row by 'system'.
   */
  test("a firm that shares only the website with a 'do not contact' firm is also SHOWN as do not contact", async () => {
    const site = `zzaudit-${marker().toLowerCase()}.example`;
    const first = await world.firm({ domain: site });
    const second = await world.firm({ domain: `WWW.${site}` });
    const call = String((await world.startCall(first.id, A, { simulated: false })).data);
    expect((await world.saveResult(call, A, "do_not_contact")).error).toBeNull();
    // The press is refused: this part holds.
    expect(message(await world.startCall(second.id, B, { simulated: false }))).toMatch(
      /do_not_contact/,
    );
    expect((await world.status(second.id)).status).toBe("do_not_contact");
  });
});

describe("one list per firm: two places at once", () => {
  const createGroup = async (city: string, firmIds: string[]) => {
    const rules = must(
      await db().from("list_rules_version").select("version").order("version").limit(1).single(),
    ) as { version: number };
    return db().rpc("create_group", {
      p_city_key: city,
      p_seq: 1,
      p_rules_version: rules.version,
      p_actor: A,
      p_note: null,
      p_members: firmIds.map((firm_id, i) => ({
        firm_id,
        position: i + 1,
        slot: "solo",
        reason: "made-up",
      })),
    });
  };

  it("two places make their lists at the same instant and share one firm, 15 rounds: the firm ends in exactly one list", async () => {
    for (let round = 0; round < 15; round++) {
      const [shared, onlyOne, onlyTwo] = [
        await world.firm(),
        await world.firm(),
        await world.firm(),
      ];
      const cities = [`${world.cityKey}-p${round}a`, `${world.cityKey}-p${round}b`];
      for (const [i, city] of cities.entries())
        must(
          await db()
            .from("pool_member")
            .insert(
              [shared.id, i === 0 ? onlyOne.id : onlyTwo.id].map((firm_id) => ({
                city_key: city,
                firm_id,
              })),
            ),
        );
      const results = await together(2, (i) =>
        createGroup(cities[i], [shared.id, i === 0 ? onlyOne.id : onlyTwo.id]),
      );
      expect(results.filter((r) => !r.error)).toHaveLength(1);
      const lists = must(
        await db().from("group_member").select("group_id").eq("firm_id", shared.id),
      ) as { group_id: string }[];
      expect(lists).toHaveLength(1);
    }
  }, 60_000);

  it("two places at the same instant, each with one sister of the same practice, 15 rounds: the practice ends in exactly one list", async () => {
    for (let round = 0; round < 15; round++) {
      const [one, two] = await world.sisters({ keyed: false });
      const cities = [`${world.cityKey}-s${round}a`, `${world.cityKey}-s${round}b`];
      must(
        await db()
          .from("pool_member")
          .insert([
            { city_key: cities[0], firm_id: one.id },
            { city_key: cities[1], firm_id: two.id },
          ]),
      );
      const results = await together(2, (i) => createGroup(cities[i], [i === 0 ? one.id : two.id]));
      expect(results.map(message).filter((m) => m === "")).toHaveLength(1);
    }
  }, 60_000);

  /**
   * WEAK. "One practice, one list" lives only inside create_group. The table itself stops the same
   * firm from being in two lists, but a sister can be added to a second list by a direct write,
   * and a whole list can be deleted by the app's role (its members go with it), which no screen
   * needs.
   * Proposed fix (SQL): revoke INSERT, UPDATE and DELETE on firm_group and group_member from the
   * app's role for non-demo lists (create_group as SECURITY DEFINER), or add the sister check to a
   * trigger on group_member and a BEFORE DELETE guard on non-demo firm_group rows.
   */
  test.skipIf(!HAS_PSQL)(
    "a sister cannot be written into a second list directly, and a real list cannot be deleted by the app's role",
    async () => {
      const [one, two] = await world.sisters({ keyed: false });
      const city = `${world.cityKey}-direct`;
      must(
        await db()
          .from("pool_member")
          .insert([{ city_key: city, firm_id: one.id }]),
      );
      const made = await createGroup(city, [one.id]);
      expect(made.error).toBeNull();
      const out = inRolledBackSession(
        [
          `with g as (insert into firm_group (city_key, seq, rules_version, created_by) select '${city}-two', 1, rules_version, 'ZZAUDIT' from firm_group where id = '${String(made.data)}' returning id) insert into group_member (group_id, firm_id, position, slot, reason) select id, '${two.id}', 1, 'solo', 'made-up' from g;`,
          `select 'SISTER ' || (select count(*) from group_member where firm_id = '${two.id}')::text;`,
          `delete from firm_group where id = '${String(made.data)}';`,
          `select 'LIST ' || (select count(*) from firm_group where id = '${String(made.data)}')::text;`,
        ].join("\n"),
      );
      expect(tagged(out, "SISTER")).toEqual(["0"]);
      expect(tagged(out, "LIST")).toEqual(["1"]);
    },
  );
});

describe("the wrong-password limit", () => {
  const hash = () => `zzaudit${marker().toLowerCase()}`;

  it("30 wrong passwords counted at the same instant are all counted", async () => {
    const ip = hash();
    await together(30, () =>
      db().rpc("note_wrong_password", { p_ip_hash: ip, p_window_seconds: 900 }),
    );
    expect(
      Number(
        must(await db().rpc("wrong_password_count", { p_ip_hash: ip, p_window_seconds: 900 })),
      ),
    ).toBe(30);
    await db().from("login_failure").delete().eq("ip_hash", ip);
  });

  describe("through the login action itself", () => {
    const state = { address: "203.0.113.7", session: 0 };
    beforeAll(() => {
      vi.doMock("next/headers", () => ({
        headers: async () => new Headers({ "x-forwarded-for": state.address }),
        cookies: async () => ({
          get: () => undefined,
          set: () => undefined,
          delete: () => undefined,
        }),
      }));
      vi.doMock("next/navigation", () => ({
        redirect: (to: string) => {
          throw new Error(`REDIRECT ${to}`);
        },
      }));
      vi.doMock("@/lib/auth/server", () => ({
        writeSession: async () => void state.session++,
        getSession: async () => null,
        clearSession: async () => undefined,
      }));
      process.env.APP_PASSWORD = "zzaudit-right-password";
      process.env.SESSION_SECRET =
        process.env.SESSION_SECRET ?? "zzaudit-session-secret-of-enough-length";
      process.env.LOGIN_MAX_WRONG_PASSWORDS = "5";
      process.env.LOGIN_WINDOW_MINUTES = "15";
    });
    const attempt = async (password: string): Promise<string> => {
      const { loginAction } = await import("@/lib/actions/auth");
      const form = new FormData();
      form.set("password", password);
      try {
        return (await loginAction({}, form)).error ?? "";
      } catch (error) {
        return (error as Error).message;
      }
    };
    const forget = async () => {
      const { addressHash } = await import("@/lib/auth/session");
      for (const address of ["203.0.113.7", "203.0.113.8", "203.0.113.9"])
        await db()
          .from("login_failure")
          .delete()
          .eq("ip_hash", addressHash(address, process.env.SESSION_SECRET!));
    };
    afterAll(forget);

    it("one after another: the fifth wrong password closes the door, and then even the right password is refused from that address", async () => {
      await forget();
      state.address = "203.0.113.7";
      for (let i = 0; i < 4; i++)
        expect(await attempt("wrong")).toBe("That password is not right.");
      expect(await attempt("wrong")).toMatch(/Too many wrong passwords/);
      expect(await attempt("zzaudit-right-password")).toMatch(/Too many wrong passwords/);
      // Another address is not affected.
      state.address = "203.0.113.8";
      expect(await attempt("zzaudit-right-password")).toBe("REDIRECT /welcome");
    });

    /**
     * WEAK. Three ways around or against the limit, all seen here:
     * 1. The count is read first and written later, so guesses sent at the same instant all pass
     *    the check: 30 at once with a limit of 5 are all compared with the password.
     * 2. The address is whatever the request's "x-forwarded-for" header says first. Where the
     *    platform does not overwrite that header, a guesser changes it on every request and is
     *    never limited, and anyone can lock the office out by sending wrong passwords with the
     *    office's address in the header.
     * 3. Everyone behind one address (one office) is locked together for the whole window, and a
     *    right password does not clear the count.
     * Proposed fix: count before comparing in one database call (note_attempt returns the new
     * count; compare only when it is within the limit, and delete the rows of that address after a
     * right password); take the address only from the header the hosting platform sets itself
     * (documented per platform), not from the first entry of x-forwarded-for; add a small global
     * limit as a backstop.
     */
    test("30 guesses at the same instant with a limit of 5: at most 5 are compared with the password", async () => {
      await forget();
      state.address = "203.0.113.9";
      const answers = await together(30, () => attempt("wrong"));
      const compared = answers.filter((a) => a.startsWith("That password is not right"));
      expect(compared.length).toBeLessThanOrEqual(5);
    });

    test("a guesser who changes the forwarded-for header on every try is still limited", async () => {
      await forget();
      const answers: string[] = [];
      for (let i = 0; i < 12; i++) {
        state.address = `198.51.100.${i + 1}`;
        answers.push(await attempt("wrong"));
      }
      const { addressHash } = await import("@/lib/auth/session");
      for (let i = 0; i < 12; i++)
        await db()
          .from("login_failure")
          .delete()
          .eq("ip_hash", addressHash(`198.51.100.${i + 1}`, process.env.SESSION_SECRET!));
      expect(answers.some((a) => /Too many/.test(a))).toBe(true);
    });
  });
});
