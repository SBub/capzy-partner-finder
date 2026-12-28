/**
 * H. Never show one firm as two (one row per company number, one per Google listing), never join two
 * records without a trace, and never keep Google's content: only the listing's id.
 *
 * Enforced in the database: unique company number, unique Google place id, a check that a firm has
 * one of them; a "possible same firm" is a row in firm_link (unique per pair), not a merge;
 * merge_google_firm and unmatch_website are single transactions.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { db, must } from "@/lib/db";
import {
  APP_ROOT,
  HAS_PSQL,
  inRolledBackSession,
  makeWorld,
  marker,
  tagged,
  together,
  type World,
} from "./helpers";

let world: World;
beforeAll(async () => {
  world = await makeWorld();
});
afterAll(() => world.cleanup());

const firmRow = async (id: string) =>
  must(
    await db()
      .from("firm")
      .select("id, company_number, google_place_id, website_domain, size_label")
      .eq("id", id)
      .maybeSingle(),
  ) as {
    id: string;
    company_number: string | null;
    google_place_id: string | null;
    website_domain: string | null;
    size_label: string;
  } | null;

describe("H. one row per source id", () => {
  it("a second firm with the same company number or the same Google place id is refused, and a firm needs one of the two", async () => {
    const a = await world.firm({ label: "Unique" });
    const g = await world.firm({ label: "Unique Listing", onCompaniesHouse: false });
    const place = (await firmRow(g.id))!.google_place_id;
    expect(
      (
        await db()
          .from("firm")
          .insert({ name: "Audit Test Copy", company_number: a.companyNumber })
          .select()
      ).error?.code,
    ).toBe("23505");
    expect(
      (await db().from("firm").insert({ name: "Audit Test Copy", google_place_id: place }).select())
        .error?.code,
    ).toBe("23505");
    expect(
      (await db().from("firm").insert({ name: "Audit Test Nothing" }).select()).error?.code,
    ).toBe("23514");
  });

  /**
   * 15 rounds, 4 writers at the same moment saving the same new Google listing with the statement the
   * search uses (upsert on google_place_id). Why 15 x 4: each round starts from "no such firm", which
   * is exactly when a check-then-insert would create duplicates; an upsert on a unique index cannot.
   */
  it("four searches saving the same new listing at once make one firm, 15 times in a row", async () => {
    const counts: number[] = [];
    for (let round = 0; round < 15; round++) {
      const place = `ZZAUDIT-PLACE-${marker()}`;
      const results = await together(4, () =>
        db()
          .from("firm")
          .upsert(
            { name: "Audit Test Listing Race", google_place_id: place },
            { onConflict: "google_place_id" },
          )
          .select("id"),
      );
      for (const r of results) expect(r.error).toBeNull();
      const rows = must(await db().from("firm").select("id").eq("google_place_id", place)) as {
        id: string;
      }[];
      world.firmIds.push(...rows.map((r) => r.id));
      counts.push(rows.length);
    }
    expect(counts).toEqual(Array(15).fill(1));
  }, 60_000);
});

describe("H. a possible match is a row, a proven match is one transaction, and it can be undone", () => {
  it("a 'possible same firm' link is one row per pair and changes neither firm", async () => {
    const [a, g] = [
      await world.firm({ label: "Link" }),
      await world.firm({ label: "Link Listing", onCompaniesHouse: false }),
    ];
    const [firm_a, firm_b] = [a.id, g.id].sort();
    must(
      await db()
        .from("firm_link")
        .insert({ firm_a, firm_b, matched_on: ["name"] }),
    );
    expect(
      (
        await db()
          .from("firm_link")
          .insert({ firm_a, firm_b, matched_on: ["postcode"] })
          .select()
      ).error?.code,
    ).toBe("23505");
    expect(
      (
        await db()
          .from("firm_link")
          .insert({ firm_a: firm_b, firm_b: firm_a, matched_on: ["name"] })
          .select()
      ).error?.code,
    ).toBe("23514");
    expect(
      (
        await db()
          .from("firm_link")
          .update({ state: "merged" })
          .eq("firm_a", firm_a)
          .eq("firm_b", firm_b)
          .select()
      ).error?.code,
    ).toBe("23514");
    expect((await firmRow(a.id))!.google_place_id).toBeNull();
    expect(await firmRow(g.id)).not.toBeNull();
  });

  it("joining a listing to its company moves the listing id and the website facts, and undoing takes them off again", async () => {
    const ch = await world.firm({ label: "Join" });
    const g = await world.firm({
      label: "Join Listing",
      onCompaniesHouse: false,
      domain: `zzaudit-${marker().toLowerCase()}.example`,
    });
    const place = (await firmRow(g.id))!.google_place_id;
    const page = must(
      await db()
        .from("page_snapshot")
        .insert({
          firm_id: g.id,
          url: "https://made-up.example/",
          content_text: "We are a made-up accounting practice.",
          content_hash: "x",
        })
        .select("id")
        .single(),
    ) as { id: string };
    must(
      await db().from("fact").insert({
        firm_id: g.id,
        key: "web.is_accounting_practice",
        status: "found",
        value: true,
        source: "website",
        source_url: "https://made-up.example/",
        quote: "We are a made-up accounting practice.",
        page_snapshot_id: page.id,
        fetched_at: new Date().toISOString(),
      }),
    );

    expect(
      must(await db().rpc("merge_google_firm", { p_google_firm: g.id, p_ch_firm: ch.id })),
    ).toBe("merged");
    expect(await firmRow(g.id)).toBeNull();
    expect((await firmRow(ch.id))!.google_place_id).toBe(place);
    expect(
      must(await db().from("fact").select("key").eq("firm_id", ch.id).like("key", "web.%")),
    ).toHaveLength(1);
    expect(must(await db().from("page_snapshot").select("id").eq("firm_id", ch.id))).toHaveLength(
      1,
    );

    // Undo: the listing, the website and everything read from it are taken off the company again.
    must(await db().rpc("unmatch_website", { p_firm_id: ch.id }));
    expect(await firmRow(ch.id)).toMatchObject({
      company_number: ch.companyNumber,
      google_place_id: null,
      website_domain: null,
      size_label: "not_confirmed",
    });
    expect(
      must(await db().from("fact").select("key").eq("firm_id", ch.id).like("key", "web.%")),
    ).toHaveLength(0);
    expect(must(await db().from("page_snapshot").select("id").eq("firm_id", ch.id))).toHaveLength(
      0,
    );
    expect(
      must(
        await db()
          .from("website_lookup")
          .select("outcome, rejected_place_id")
          .eq("firm_id", ch.id)
          .single(),
      ),
    ).toEqual({ outcome: "rejected", rejected_place_id: place });
  });

  it("a listing that already has a call, a status or a place in a list is never merged away", async () => {
    const ch = await world.firm({ label: "History" });
    const g = await world.firm({ label: "History Listing", onCompaniesHouse: false });
    const call = await world.startCall(g.id, "ZZAUDIT Person A");
    must(await world.saveResult(call.data as string, "ZZAUDIT Person A", "no_answer"));
    expect(
      must(await db().rpc("merge_google_firm", { p_google_firm: g.id, p_ch_firm: ch.id })),
    ).toBe("has_history");
    expect(await firmRow(g.id)).not.toBeNull();
    expect((await firmRow(ch.id))!.google_place_id).toBeNull();
  });

  it("a company that already has another listing keeps it", async () => {
    const ch = await world.firm({ label: "Taken", placeId: `ZZAUDIT-PLACE-${marker()}` });
    const g = await world.firm({ label: "Taken Listing", onCompaniesHouse: false });
    expect(
      must(await db().rpc("merge_google_firm", { p_google_firm: g.id, p_ch_firm: ch.id })),
    ).toBe("target_has_another_listing");
  });
});

const searchSource = () => {
  const dir = path.join(APP_ROOT, "src/lib/search");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => readFileSync(path.join(dir, f), "utf8"))
    .join("\n");
};
const allSource = (dir = path.join(APP_ROOT, "src")): string =>
  readdirSync(dir, { withFileTypes: true })
    .filter((e) => !(e.isDirectory() && e.name === "learning"))
    .map((e) =>
      e.isDirectory()
        ? allSource(path.join(dir, e.name))
        : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
          ? readFileSync(path.join(dir, e.name), "utf8")
          : "",
    )
    .join("\n");

describe("H. what is missing", () => {
  /**
   * WEAK (source scan, the closest honest automated check). unmatch_website writes down which Google
   * listing was wrong (website_lookup.rejected_place_id), but no code ever reads it. So the next
   * search can attach the same wrong listing to the same company again.
   * Fix (code, src/lib/search/steps.ts lookUpListing and linkOne): skip a place id that equals the
   * firm's rejected_place_id.
   */
  test.fails("the search reads the rejected listing before attaching a listing again", () => {
    expect(searchSource()).toMatch(/rejected_place_id/);
  });

  /**
   * WEAK (source scan). firm_link has the states "same" and "different" and the columns decided_by and
   * decided_at for a person's decision, but there is no screen and no action that writes them. A
   * "possible duplicate" stays possible for ever; the list picker then gives the pair one place.
   * Fix (code): one server action "these are the same / these are different" on the firm page that
   * updates firm_link (and calls merge_google_firm for "same").
   */
  test.fails("a person can decide that two possible duplicates are the same or different", () => {
    expect(allSource()).toMatch(/decided_by/);
  });
});

describe.skipIf(!HAS_PSQL)("H. only the id of a Google listing is kept", () => {
  it("the tables have no column for Google's name, address, phone, rating or opening hours", () => {
    const out = inRolledBackSession(
      `
      select 'COLS ' || string_agg(column_name, ',' order by column_name) from information_schema.columns where table_schema = 'public' and table_name = 'firm';
      select 'GOOGLE_COLS ' || coalesce(string_agg(table_name || '.' || column_name, ',' order by 1), '') from information_schema.columns
       where table_schema = 'public' and (column_name ~ '(google|place|rating|opening|review)') and column_name not in ('google_place_id', 'rejected_place_id', 'place_lookup_at');
    `,
      "postgres",
    );
    expect(tagged(out, "COLS")).toEqual([
      "call_label,company_number,created_at,google_place_id,id,legal_form,name,practice_key,size_label,website_domain",
    ]);
    expect(tagged(out, "GOOGLE_COLS")).toEqual([""]);
  });

  it("the code that saves a Google listing writes a fixed placeholder name and the id, nothing else from Google", () => {
    const steps = readFileSync(path.join(APP_ROOT, "src/lib/search/steps.ts"), "utf8");
    // The only firm insert for a listing: name is the constant, the rest is the id.
    expect(steps).toMatch(
      /upsert\(\s*\{ name: PLACES_ONLY_NAME, google_place_id: place\.placeId \}/,
    );
    // No fact is ever saved with Google as its source.
    expect(allSource()).not.toMatch(/source:\s*"google_places"[^|]*fetched_at/);
  });
});
