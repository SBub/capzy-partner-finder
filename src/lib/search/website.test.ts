import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "../pick/fake-db";
import { websiteForFirm } from "./website";

const fake = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  db: () => fake.db,
}));

let asked: string[] = [];
const listings = (byPlace: Record<string, string | undefined>) => {
  asked = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(String(url));
    const id = decodeURIComponent(String(url).split("/places/")[1]);
    return new Response(JSON.stringify({ id, websiteUri: byPlace[id] }), {
      status: id in byPlace ? 200 : 404,
      headers: { "Content-Type": "application/json" },
    });
  });
};

const office = (firm_id: string) => ({
  firm_id,
  address_key: "ZZ1 1ZZ|12",
  source: "companies_house",
});
const officers = (firm_id: string) => ({
  firm_id,
  key: "ch.officers",
  status: "found",
  value: [{ name: "PLACEHOLDER, Ada", role: "director" }],
  superseded_at: null,
  removed_at: null,
});
const world = (
  firms: { id: string; website_domain?: string | null; google_place_id?: string | null }[],
) =>
  fakeDb({
    firm: firms.map((f) => ({ website_domain: null, google_place_id: null, ...f })),
    firm_office: [office("a"), office("b")],
    fact: [officers("a"), officers("b")],
  });

beforeEach(() => vi.stubEnv("GOOGLE_PLACES_API_KEY", "made-up-key"));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("where a firm's website is, for reading it now", () => {
  it("a domain proven on the firm's own pages is used first, and Google is not asked", async () => {
    listings({ "TESTPLACE-A": "https://from-listing.example/" });
    fake.db = world([
      { id: "a", website_domain: "made-up-firm.example", google_place_id: "TESTPLACE-A" },
    ]);
    expect(await websiteForFirm("a")).toBe("https://made-up-firm.example");
    expect(asked).toEqual([]);
  });

  it("without a saved domain the firm's map listing is asked now", async () => {
    listings({ "TESTPLACE-A": "https://www.from-listing.example/contact" });
    fake.db = world([{ id: "a", google_place_id: "TESTPLACE-A" }]);
    expect(await websiteForFirm("a")).toBe("https://www.from-listing.example/contact");
  });

  it("a firm without a listing uses the listing of a sister company", async () => {
    listings({ "TESTPLACE-B": "https://sister.example/" });
    fake.db = world([{ id: "a" }, { id: "b", google_place_id: "TESTPLACE-B" }]);
    expect(await websiteForFirm("a")).toBe("https://sister.example/");
  });

  it("null when there is no listing, the listing is gone, it shows no website, or the address is not a site of its own", async () => {
    listings({});
    fake.db = world([{ id: "a" }, { id: "b" }]);
    expect(await websiteForFirm("a")).toBeNull();
    expect(asked).toEqual([]);

    fake.db = world([{ id: "a", google_place_id: "TESTPLACE-GONE" }]);
    expect(await websiteForFirm("a")).toBeNull();

    listings({ "TESTPLACE-A": undefined });
    fake.db = world([{ id: "a", google_place_id: "TESTPLACE-A" }]);
    expect(await websiteForFirm("a")).toBeNull();

    listings({ "TESTPLACE-A": "https://intranet/" });
    expect(await websiteForFirm("a")).toBeNull();
  });

  it("null for an unknown firm, and when the Google key is missing", async () => {
    listings({ "TESTPLACE-A": "https://from-listing.example/" });
    fake.db = world([{ id: "a", google_place_id: "TESTPLACE-A" }]);
    expect(await websiteForFirm("nobody")).toBeNull();
    vi.stubEnv("GOOGLE_PLACES_API_KEY", "");
    expect(await websiteForFirm("a")).toBeNull();
    expect(asked).toEqual([]);
  });
});
