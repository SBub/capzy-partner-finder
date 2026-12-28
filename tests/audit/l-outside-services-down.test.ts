/**
 * L. Never let an outside service that is down take the list or a firm page with it.
 *
 * Enforced in application code: the list and the firm page read saved rows only; the one live lookup
 * (the phone number from the Google listing on the firm page) waits 3 seconds at most, swallows every
 * error and sits in its own loading boundary.
 * This is not a database matter. The closest honest automated test: every outside address is made
 * unreachable and all keys are removed, then the same data functions the two pages call are run
 * against a made-up firm in a made-up list. It does not render the React pages in a browser.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, must } from "@/lib/db";
import { numberNeeded } from "@/lib/pick";
import { callSheet, currentScript } from "@/lib/playbook";
import { getCities, getFirmList, getFirmPage } from "@/lib/queries/firms";
import { getPracticeState } from "@/lib/queries/practice";
import { getSearchRun, practicePlaceId } from "@/lib/search";
import { freshPlace } from "@/lib/sources/google-places";
import { APP_ROOT, makeWorld, marker, type World } from "./helpers";

const KEYS = [
  "COMPANIES_HOUSE_API_KEY",
  "GOOGLE_PLACES_API_KEY",
  "OPENROUTER_API_KEY",
  "NEXT_PUBLIC_POSTHOG_KEY",
  "ANTHROPIC_API_KEY",
];
const saved: Record<string, string | undefined> = {};
const outside: string[] = [];
let realFetch: typeof fetch;
let world: World;
let firmId: string;

beforeAll(async () => {
  world = await makeWorld();
  const firm = await world.firm({
    label: "Services Down",
    placeId: `ZZAUDIT-PLACE-${marker()}`,
    domain: `zzaudit-${marker().toLowerCase()}.example`,
  });
  firmId = firm.id;
  await world.inPool([firm.id]);
  must(
    await db()
      .from("fact")
      .insert({
        firm_id: firm.id,
        key: "ch.status",
        status: "found",
        value: { status: "active", type: "ltd" },
        source: "companies_house",
        source_url: "https://registry.example/made-up",
        fetched_at: new Date().toISOString(),
      }),
  );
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
      p_city_key: world.cityKey,
      p_seq: 1,
      p_rules_version: rules.version,
      p_actor: "ZZAUDIT Person A",
      p_note: null,
      p_members: [{ firm_id: firm.id, position: 1, slot: "solo", reason: "made-up" }],
    }),
  );
  must(
    await db().from("search_run").insert({
      city_key: world.cityKey,
      city_label: "Zzaudit Made-Up Place",
      started_by: "ZZAUDIT Person A",
      status: "done",
      step: "done",
      finished_at: new Date().toISOString(),
    }),
  );

  // From here on: no keys, and every address that is not this machine fails like a dead network.
  for (const key of KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  realFetch = globalThis.fetch;
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    const host = new URL(url).hostname;
    if (host !== "127.0.0.1" && host !== "localhost") {
      outside.push(host);
      return Promise.reject(new TypeError("fetch failed"));
    }
    return realFetch(input, init);
  }) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  for (const key of KEYS) if (saved[key] !== undefined) process.env[key] = saved[key];
  await world.cleanup();
});

describe("L. with every outside service unreachable and every key missing", () => {
  it("the list page has its data: cities, the search state, the 20, and the 'number needed' list", async () => {
    expect((await getCities()).some((c) => c.cityKey === world.cityKey)).toBe(true);
    expect((await getSearchRun(world.cityKey))?.status).toBe("done");
    const list = await getFirmList(world.cityKey);
    expect(list?.rows.map((r) => r.firmId)).toEqual([firmId]);
    expect(Array.isArray(await numberNeeded(world.cityKey, 200))).toBe(true);
    expect(outside).toEqual([]);
  });

  it("the firm page has its data: the firm, its facts with sources, the call sheet, the script, the practice state", async () => {
    const page = await getFirmPage(firmId);
    expect(page).not.toBeNull();
    expect(JSON.stringify(page)).toContain("registry.example/made-up");
    expect(await callSheet(firmId)).toBeTruthy();
    expect((await currentScript()).version).toBeGreaterThanOrEqual(1);
    expect(await getPracticeState(firmId)).toBeTruthy();
    await practicePlaceId(firmId);
    expect(outside).toEqual([]);
  });

  it("the one live lookup on the firm page gives up quietly: no key means no request at all", async () => {
    expect(await freshPlace("ZZAUDIT-PLACE-NO-KEY")).toBeNull();
    expect(outside).toEqual([]);
  });

  it("with a key but Google unreachable, the lookup fails as an error the page catches, and nothing else is asked", async () => {
    process.env.GOOGLE_PLACES_API_KEY = "zzaudit-not-a-real-key";
    try {
      // The same race the page runs (3 seconds at most); here the deadline makes the lookup stop retrying.
      const started = Date.now();
      const result = await Promise.race([
        freshPlace("ZZAUDIT-PLACE-DOWN", Date.now() + 500).then(
          () => "answered",
          () => "failed",
        ),
        new Promise<string>((resolve) => setTimeout(() => resolve("timer"), 3000)),
      ]);
      expect(["failed", "timer"]).toContain(result);
      expect(Date.now() - started).toBeLessThan(3500);
      expect(new Set(outside)).toEqual(new Set(["places.googleapis.com"]));
    } finally {
      delete process.env.GOOGLE_PLACES_API_KEY;
    }
  }, 10_000);

  it("the firm page code wraps that lookup in a 3 second limit, a catch-all and its own loading boundary", () => {
    const page = readFileSync(path.join(APP_ROOT, "src/app/(app)/firms/[firmId]/page.tsx"), "utf8");
    const fn = page.slice(
      page.indexOf("async function googleListing"),
      page.indexOf("async function googleListing") + 700,
    );
    expect(fn).toMatch(/Promise\.race\(\[\s*freshPlace\(placeId\)/);
    expect(fn).toMatch(/setTimeout\(\(\) => resolve\(null\), 3000\)/);
    expect(fn).toMatch(/\} catch \{\s*return \{ phone: null, mapsUrl: null \}/);
    // It is the only outside call of the page, and the list page has none.
    expect(page.match(/freshPlace\(/g)).toHaveLength(1);
    const list = readFileSync(path.join(APP_ROOT, "src/app/(app)/page.tsx"), "utf8");
    expect(list).not.toMatch(/sources\/|fetch\(/);
  });
});
