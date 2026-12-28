import { randomInt, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CheckResult } from "../contracts";
import { db, must } from "../db";
import type { FetchLike } from "../extract/fetch-pages";
import { pickGroup } from "../pick";
import { testWorld } from "../pick/test-db";
import { SCRIPT_V1 } from "../playbook";
import { runChecks, runChecksWith } from "./index";
import { findContactCode, findNames, readSourceFiles } from "./scan";
import {
  NO_RIGHT,
  ownerDelete,
  ownerInsert,
  ownerRefusal,
  ownerSql,
} from "../../../tests/setup/owner";

const roots: string[] = [];
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "checks-test-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const byId = (results: CheckResult[], id: string) => results.find((r) => r.id === id)!;

describe("scanning the code", () => {
  it("finds a saved name as a whole word, in any letter case", () => {
    const root = repo({
      "src/a.ts": "const x = 1;\n// search zzplaceville first\n",
      "src/deep/b.tsx": "export const y = 'Zzplacevilles';",
      "scripts/c.ts": "run('QQ9 1AA')",
    });
    const files = readSourceFiles(root, ["src", "scripts"])!;
    expect(files.map((f) => f.file).sort()).toEqual(["scripts/c.ts", "src/a.ts", "src/deep/b.tsx"]);
    const hits = findNames(files, [
      { kind: "city", value: "Zzplaceville", caseSensitive: false },
      { kind: "district", value: "QQ9", caseSensitive: true },
      { kind: "district", value: "qq9", caseSensitive: true },
    ]);
    expect(hits).toEqual([
      { file: "src/a.ts", line: 2, kind: "city" },
      { file: "scripts/c.ts", line: 1, kind: "district" },
    ]);
    expect(readSourceFiles(root, ["nothing-here"])).toBeNull();
  });

  it("finds links and libraries that could contact someone", () => {
    const scheme = (word: string) => `${word}${":"}`;
    const root = repo({
      "src/ok.ts":
        "export const hotel = { title: 'x' };\nconst label: string = 'details: none';\nimport { z } from \"zod\";",
      "src/link.tsx": `<a href="${scheme("mailto")}someone@made-up.example">write</a>`,
      "src/phone.tsx": `<a href='${scheme("tel")}+000'>ring</a>`,
      "src/lib.ts": `import mailer from "node${"mailer"}";\nconst t = require("twi${"lio"}");`,
    });
    const hits = findContactCode(
      readSourceFiles(root, ["src"])!,
      JSON.stringify({ dependencies: { next: "1", ["re" + "send"]: "1" } }),
    );
    expect(hits.map((h) => h.file).sort()).toEqual([
      "package.json",
      "src/lib.ts",
      "src/lib.ts",
      "src/link.tsx",
      "src/phone.tsx",
    ]);
    expect(
      findContactCode(
        readSourceFiles(root, ["src"])!.filter((f) => f.file === "src/ok.ts"),
        JSON.stringify({ dependencies: { next: "1" } }),
      ),
    ).toEqual([]);
  });

  it("this repo itself has nothing that can phone, email or message", () => {
    const files = readSourceFiles(process.cwd(), ["src"])!;
    expect(findContactCode(files, null)).toEqual([]);
  });
});

describe("runChecks against the database", () => {
  const world = testWorld();
  const cleanRoot = repo({
    "src/a.ts": "export const fine = true;",
    "scripts/b.ts": "console.log('fine')",
    "package.json": JSON.stringify({ dependencies: { next: "1" } }),
  });
  const PAGE = "https://made-up.example/";
  let liveText = "We are a made-up accounting practice. We help builders. Call 01632 960000.";
  const requests: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    requests.push(url);
    if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
    if (url === PAGE)
      return new Response(`<p>${liveText}</p>`, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    return new Response("", { status: 404 });
  };
  const deps = { fetchImpl, root: cleanRoot, companiesHouseKey: null };
  let firmA = "";
  let firmB = "";

  beforeAll(async () => {
    firmA = await world.goodFirm({ size: "solo", estimate: 9, sectors: ["construction"] });
    firmB = await world.goodFirm({ size: "small_team", estimate: 5 });
    must(
      await db()
        .from("firm")
        .update({ website_domain: "made-up.example" })
        .in("id", [firmA, firmB]),
    );
    await pickGroup(world.cityKey, 1, "tester");
  });
  afterAll(() => world.cleanup());

  it("reports 'not run' for a city without a group, never a pass", async () => {
    const results = await runChecksWith(`${world.cityKey}-none`, deps);
    for (const id of [
      "facts_have_sources",
      "quotes_in_saved_pages",
      "sources_reopened",
      "firms_active_accountants",
    ]) {
      expect(byId(results, id).status).toBe("not_run");
    }
  });

  it("passes on good data; the two checks about calls say that no call was made yet", async () => {
    const results = await runChecksWith(world.cityKey, deps);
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
    for (const id of [
      "facts_have_sources",
      "quotes_in_saved_pages",
      "sources_reopened",
      "firms_active_accountants",
      "no_phone_or_email",
      "no_double_contact",
    ]) {
      expect(byId(results, id), id).toMatchObject({ status: "pass" });
    }
    expect(byId(results, "sources_reopened").detail).toMatch(
      /Companies House was not opened again/,
    );
    expect(byId(results, "simulated_call_label")).toMatchObject({
      status: "not_run",
      detail: "No call has been started for a firm of this list yet.",
    });
    expect(byId(results, "transcript_once")).toMatchObject({
      status: "not_run",
      detail: "No transcript has been delivered for a call of this list yet.",
    });
    expect(results.every((r) => !Number.isNaN(Date.parse(r.ranAt)) && r.title.length > 10)).toBe(
      true,
    );
    expect(requests).toContain(PAGE);
  });

  it("the contract function runs against the real repo folder", async () => {
    const results = await runChecks(`${world.cityKey}-none`);
    expect(byId(results, "no_phone_or_email").status).toBe("pass");
    expect(["pass", "fail", "not_run"]).toContain(byId(results, "no_place_in_code").status);
  });

  it("fails when a city, postcode district or firm name stored in the database is written in code", async () => {
    const run = world.cityKey.split("-").pop()!;
    const district = `QZ${run.replace(/\D/g, "").slice(0, 2) || "7"}`;
    const realLooking = must(
      await db()
        .from("firm")
        .insert({ name: `Zq Ledgerfolk ${run}`, google_place_id: `XTEST${run}` })
        .select("id")
        .single(),
    ) as { id: string };
    world.firmIds.push(realLooking.id);
    must(
      await db()
        .from("firm_office")
        .insert({
          firm_id: realLooking.id,
          postcode: `${district} 1ZZ`,
          address_key: `made-up ${run}`,
          source: "google_places",
        }),
    );
    const dirty = repo({
      "src/a.ts": `const where = "${world.cityKey}";`,
      "src/b.ts": `// near ${district}\n`,
      "scripts/c.ts": `const who = "zq ledgerfolk ${run}";`,
    });
    const result = byId(
      await runChecksWith(world.cityKey, { ...deps, root: dirty }),
      "no_place_in_code",
    );
    expect(result.status).toBe("fail");
    expect(result.detail).toMatch(/saved city name in src\/a\.ts line 1/);
    expect(result.detail).toMatch(/saved postcode district in src\/b\.ts line 1/);
    expect(result.detail).toMatch(/saved firm name in scripts\/c\.ts line 1/);
    expect(
      byId(
        await runChecksWith(world.cityKey, { ...deps, root: repo({ "other/x.ts": "" }) }),
        "no_place_in_code",
      ).status,
    ).toBe("not_run");
  });

  it("fails when code could email someone", async () => {
    const dirty = repo({ "src/a.tsx": `<a href="${"mailto"}${":"}x@made-up.example">x</a>` });
    expect(
      byId(await runChecksWith(world.cityKey, { ...deps, root: dirty }), "no_phone_or_email")
        .status,
    ).toBe("fail");
  });

  it("fails when a shared office has a client estimate", async () => {
    const shared = await world.firm();
    await world.fact(shared, "address.shared_office", { shared: true, companiesAtAddress: 600 });
    const estimate = await world.fact(shared, "estimate.clients", 600);
    const result = byId(await runChecksWith(world.cityKey, deps), "shared_offices");
    expect(result.status).toBe("fail");
    expect(result.detail).toContain(shared);
    must(await db().from("fact").delete().eq("id", estimate));
    expect(byId(await runChecksWith(world.cityKey, deps), "shared_offices").status).not.toBe(
      "fail",
    );
  });

  it("fails when an estimate is not marked; a found fact without a source cannot even be saved", async () => {
    const refused = await db().from("fact").insert({
      firm_id: firmA,
      key: "ch.incorporated_on",
      status: "found",
      value: "2001-01-01",
      source: "companies_house",
      source_url: null,
      fetched_at: new Date().toISOString(),
    });
    expect(refused.error?.message).toMatch(/check constraint/);
    const unmarked = await world.fact(firmB, "estimate.clients_by_guess", 3, { isEstimate: false });
    const result = byId(await runChecksWith(world.cityKey, deps), "facts_have_sources");
    expect(result.status).toBe("fail");
    expect(result.detail).toContain("estimate.clients_by_guess");
    must(await db().from("fact").delete().eq("id", unmarked));
    expect(byId(await runChecksWith(world.cityKey, deps), "facts_have_sources").status).toBe(
      "pass",
    );
  });

  it("removes a website fact when the live page no longer has the quote", async () => {
    liveText = "We are a made-up accounting practice. We now help bakers. Call 01632 960000.";
    const results = await runChecksWith(world.cityKey, deps);
    const reopened = byId(results, "sources_reopened");
    expect(reopened.status).toBe("fail");
    expect(reopened.detail).toContain("web.sectors");
    const removed = must(
      await db()
        .from("fact")
        .select("key, removed_at, removed_reason")
        .eq("firm_id", firmA)
        .not("removed_at", "is", null),
    ) as { key: string; removed_reason: string }[];
    expect(removed.map((r) => r.key)).toEqual(["web.sectors"]);
    expect(removed[0].removed_reason).toMatch(/no longer on the live page/);
    // The practice quote is still on the page, so the firm still counts as an accountant.
    expect(byId(results, "firms_active_accountants").status).toBe("pass");
    expect(byId(await runChecksWith(world.cityKey, deps), "sources_reopened").status).toBe("pass");
  });

  it("does not remove anything when a page cannot be opened", async () => {
    const down: FetchLike = async () => {
      throw new Error("offline");
    };
    const result = byId(
      await runChecksWith(world.cityKey, { ...deps, fetchImpl: down }),
      "sources_reopened",
    );
    expect(result.status).toBe("not_run");
    const removed = must(
      await db().from("fact").select("id").eq("firm_id", firmB).not("removed_at", "is", null),
    ) as unknown[];
    expect(removed).toHaveLength(0);
  });

  it("compares Companies House through its API when the key is set", async () => {
    const withCh: FetchLike = async (url, init) => {
      if (url.startsWith("https://api.company-information.service.gov.uk/company/TEST")) {
        expect((init.headers as Record<string, string>).authorization).toMatch(/^Basic /);
        return new Response(JSON.stringify({ company_status: "dissolved" }), { status: 200 });
      }
      return fetchImpl(url, init);
    };
    const results = await runChecksWith(world.cityKey, {
      ...deps,
      fetchImpl: withCh,
      companiesHouseKey: "made-up-key",
    });
    expect(byId(results, "sources_reopened").status).toBe("fail");
    expect(byId(results, "sources_reopened").detail).toContain("ch.status");
    expect(byId(results, "firms_active_accountants").status).toBe("fail");
  });

  it("removes a website fact whose quote is not in the saved page, and then the list check fails", async () => {
    // The database refuses to save a quote that is not on the page, so the fact itself cannot be made wrong.
    const direct = await db()
      .from("fact")
      .update({ quote: "We are the best accountants in the land." })
      .eq("firm_id", firmB)
      .eq("key", "web.is_accounting_practice")
      .select();
    expect(direct.error?.message).toContain("quote_not_on_page");
    // What can still happen is a saved page whose text changed afterwards. This check is the second line for that.
    const fact = must(
      await db()
        .from("fact")
        .select("page_snapshot_id")
        .eq("firm_id", firmB)
        .eq("key", "web.is_accounting_practice")
        .single(),
    ) as { page_snapshot_id: string };
    // The database no longer lets anyone change a saved page, the owner included. The only way left is
    // a session that switches the guards off, as a restore or a repair by hand would.
    ownerSql(
      `begin; set local session_replication_role = replica;
       update public.page_snapshot set content_text = 'This page now says something else entirely.' where id = '${fact.page_snapshot_id}';
       commit;`,
    );
    const results = await runChecksWith(world.cityKey, deps);
    expect(byId(results, "quotes_in_saved_pages").status).toBe("fail");
    const row = must(
      await db()
        .from("fact")
        .select("removed_at, removed_reason")
        .eq("firm_id", firmB)
        .eq("key", "web.is_accounting_practice")
        .single(),
    ) as { removed_at: string | null; removed_reason: string };
    expect(row.removed_at).not.toBeNull();
    expect(row.removed_reason).toMatch(/not in the saved text/);
    expect(byId(results, "firms_active_accountants").status).toBe("fail");
  });

  it("a firm cannot be put in two real groups: the database refuses, and the check stays as the second line", async () => {
    const other = ownerInsert<{ id: string }>("firm_group", {
      city_key: world.cityKey,
      seq: 77,
      rules_version: 1,
      created_by: "tester",
    })[0];
    const twice = await db()
      .from("group_member")
      .insert({ group_id: other.id, firm_id: firmA, position: 1, slot: "solo", reason: "made-up" });
    expect(twice.error?.message).toMatch(NO_RIGHT);
    expect(
      ownerRefusal(
        `insert into public.group_member (group_id, firm_id, position, slot, reason) values ('${other.id}', '${firmA}', 1, 'solo', 'made-up')`,
      ),
    ).toContain("group_member_one_list_per_firm_idx");
    expect(
      byId(await runChecksWith(world.cityKey, deps), "no_double_contact").detail,
    ).not.toContain(`firm ${firmA} is in 2 groups`);
    ownerDelete("firm_group", { id: other.id });
  });
});

describe("the two checks about calls, against the database", () => {
  const world = testWorld();
  const deps = {
    fetchImpl: (async () => new Response("", { status: 404 })) as FetchLike,
    root: repo({ "src/a.ts": "export const fine = true;", "package.json": "{}" }),
    companiesHouseKey: null,
  };
  const LINES = [
    { speaker: "Salesperson", text: "We do the paperwork for you." },
    { speaker: "Accountant", text: "I am not sure I am allowed to take a commission." },
  ];
  let firmA = "";
  let firmB = "";
  let callA = "";
  const eventId = `test-checks-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  // A script line of its own, below zero: on the live line the sweeper would pick the transcript up.
  const scriptVersion = -randomInt(1_000_000, 2_000_000_000);
  const start = async (firmId: string, simulated: boolean) =>
    must(
      await db().rpc("start_call", {
        p_firm_id: firmId,
        p_actor: "TEST Person A",
        p_script_version: scriptVersion,
        p_number_checked: true,
        p_recording: "not_asked",
        p_is_simulated: simulated,
      }),
    ) as string;
  const deliver = async () =>
    must(
      await db().rpc("receive_transcript", {
        p_event_id: eventId,
        p_call_id: callA,
        p_source: "test",
        p_occurred_at: new Date().toISOString(),
        p_lines: LINES,
      }),
    ) as { status: string };

  beforeAll(async () => {
    ownerInsert("script_version", {
      version: scriptVersion,
      line: `test-${randomUUID().slice(0, 8)}`,
      content: SCRIPT_V1,
      change_summary: "TEST line",
      approved_by: "TEST",
    });
    firmA = await world.goodFirm({ size: "solo", estimate: 9 });
    firmB = await world.goodFirm({ size: "small_team", estimate: 5 });
    await pickGroup(world.cityKey, 1, "tester");
  });
  afterAll(() => world.cleanup());

  it("pass after a simulated call with its transcript: everything it left is marked as simulated", async () => {
    callA = await start(firmA, true);
    must(
      await db().rpc("set_recording", {
        p_call_id: callA,
        p_actor: "TEST Person A",
        p_answer: "agreed",
      }),
    );
    expect((await deliver()).status).toBe("stored");
    must(
      await db().rpc("record_result", {
        p_call_id: callA,
        p_actor: "TEST Person A",
        p_result: "no_answer",
      }),
    );
    const results = await runChecksWith(world.cityKey, deps);
    expect(byId(results, "simulated_call_label")).toMatchObject({
      status: "pass",
      detail: expect.stringMatching(
        /^1 calls to firms of this list: every one is saved as simulated/,
      ),
    });
    expect(byId(results, "transcript_once")).toMatchObject({
      status: "pass",
      detail: expect.stringMatching(
        /^1 transcripts for calls of this list, each stored from exactly one delivery/,
      ),
    });
  });

  it("the same transcript sent a second time changes nothing, and the check still passes", async () => {
    expect((await deliver()).status).toBe("duplicate");
    expect(
      must(await db().from("call_transcript").select("call_id").eq("call_id", callA)),
    ).toHaveLength(1);
    expect(byId(await runChecksWith(world.cityKey, deps), "transcript_once").status).toBe("pass");
  });

  it("fails when a call of the list is saved as a real call", async () => {
    const real = await start(firmB, false);
    const check = byId(await runChecksWith(world.cityKey, deps), "simulated_call_label");
    expect(check.status).toBe("fail");
    expect(check.detail).toContain(`call ${real} of firm ${firmB} is saved as a real call`);
  });
});
