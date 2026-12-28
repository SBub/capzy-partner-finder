import { describe, expect, it, vi } from "vitest";
import { fakeDb } from "../pick/fake-db";
import {
  currentFacts,
  firmsWithFreshFact,
  legalForm,
  peopleByCompanyNumber,
  poolCount,
  poolFirms,
  topByClientsInSectors,
} from "./store";

const fake = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  db: () => fake.db,
}));

const fact = (firm_id: string, key: string, value: unknown, o: Record<string, unknown> = {}) => ({
  firm_id,
  key,
  status: "found",
  value,
  fetched_at: "2000-01-10T00:00:00Z",
  superseded_at: null,
  removed_at: null,
  ...o,
});
const estimate = (firm_id: string, total: unknown, o: Record<string, unknown> = {}) =>
  fact(firm_id, "estimate.clients_in_sectors", { total }, o);

describe("the facts in use", () => {
  it("are the current ones: a replaced fact and a fact a check removed are left out", async () => {
    fake.db = fakeDb({
      fact: [
        estimate("a", 5),
        estimate("a", 4, { superseded_at: "2000-01-05T00:00:00Z" }),
        estimate("b", 9, { removed_at: "2000-01-06T00:00:00Z" }),
        fact("a", "ch.status", { status: "active" }),
        estimate("z", 1),
      ],
    });
    const found = await currentFacts(["a", "b"], ["estimate.clients_in_sectors"]);
    expect(found.map((f) => [f.firm_id, (f.value as { total: number }).total])).toEqual([["a", 5]]);
  });
});

describe("the order in which firms are worked on: largest client estimate first", () => {
  it("largest first, the id decides a tie, and a firm without an estimate is not in the order", async () => {
    fake.db = fakeDb({
      fact: [
        estimate("c", 10),
        estimate("a", 40),
        estimate("b", 40),
        estimate("d", null, { status: "not_found" }),
        estimate("e", 99, { removed_at: "2000-01-06T00:00:00Z" }),
      ],
    });
    expect(await topByClientsInSectors(["a", "b", "c", "d", "e", "f"])).toEqual(["a", "b", "c"]);
  });

  it("an estimate saved without a total counts as zero, after every real one", async () => {
    fake.db = fakeDb({ fact: [fact("odd", "estimate.clients_in_sectors", {}), estimate("a", 1)] });
    expect(await topByClientsInSectors(["odd", "a"])).toEqual(["a", "odd"]);
  });
});

describe("the people of the companies at an address", () => {
  it("officers and owners together, per company number; a list that was not found adds nobody", async () => {
    fake.db = fakeDb({
      firm: [
        { id: "a", company_number: "TEST0001" },
        { id: "b", company_number: "TEST0002" },
        { id: "c", company_number: "TEST0003" },
      ],
      fact: [
        fact("a", "ch.officers", [
          { name: "PLACEHOLDER, Ada", role: "director" },
          { role: "director" },
        ]),
        fact("a", "ch.owners", [{ name: "Mr Bo Sample", kind: "individual" }]),
        fact("b", "ch.officers", null, { status: "not_found" }),
        fact("c", "ch.officers", [{ name: "OTHER, Cy" }]),
      ],
    });
    const people = await peopleByCompanyNumber(["TEST0001", "TEST0002", "TEST0001", "TEST0404"]);
    expect(people.get("TEST0001")?.sort()).toEqual(["Mr Bo Sample", "PLACEHOLDER, Ada"]);
    expect(people.has("TEST0002")).toBe(false);
    expect(people.has("TEST0003")).toBe(false);
    expect(people.has("TEST0404")).toBe(false);
  });
});

describe("what a repeat search does not fetch again", () => {
  it("a fact fetched at or after the cut-off is fresh; an older one, or none, is not", async () => {
    fake.db = fakeDb({
      fact: [
        fact("old", "ch.owners", [], { fetched_at: "2000-01-09T23:59:59Z" }),
        fact("edge", "ch.owners", [], { fetched_at: "2000-01-10T00:00:00Z" }),
        fact("new", "ch.owners", null, { status: "not_found", fetched_at: "2000-01-11T00:00:00Z" }),
        fact("other", "ch.officers", [], { fetched_at: "2000-01-11T00:00:00Z" }),
      ],
    });
    const fresh = await firmsWithFreshFact(
      ["old", "edge", "new", "other", "none"],
      "ch.owners",
      "2000-01-10T00:00:00.000Z",
    );
    expect([...fresh].sort()).toEqual(["edge", "new"]);
  });
});

describe("the firms a search found in its city", () => {
  const run = { id: "run-2", city_key: "madeupton", city_label: "Madeupton" };

  it("are the ones this search saw, in a stable order, with the registered office only", async () => {
    fake.db = fakeDb({
      pool_member: [
        { city_key: "madeupton", firm_id: "b", last_seen_run: "run-2" },
        { city_key: "madeupton", firm_id: "a", last_seen_run: "run-2" },
        { city_key: "madeupton", firm_id: "gone", last_seen_run: "run-1" },
        { city_key: "elsewhere", firm_id: "z", last_seen_run: "run-2" },
        { city_key: "madeupton", firm_id: "deleted", last_seen_run: "run-2" },
      ],
      firm: [
        {
          id: "a",
          name: "MADE UP A LIMITED",
          company_number: "TEST0001",
          google_place_id: null,
          website_domain: "a.example",
        },
        {
          id: "b",
          name: "Google Maps listing",
          company_number: null,
          google_place_id: "TESTPLACE-B",
          website_domain: null,
        },
        {
          id: "gone",
          name: "MADE UP GONE LIMITED",
          company_number: "TEST0009",
          google_place_id: null,
          website_domain: null,
        },
      ],
      firm_office: [
        { firm_id: "a", postcode: "ZZ1 1ZZ", address_key: "ZZ1 1ZZ|12", source: "companies_house" },
        { firm_id: "b", postcode: "", address_key: "area:madeupton", source: "google_places" },
      ],
    });
    expect(await poolFirms(run)).toEqual([
      {
        id: "a",
        name: "MADE UP A LIMITED",
        company_number: "TEST0001",
        google_place_id: null,
        website_domain: "a.example",
        postcode: "ZZ1 1ZZ",
        address_key: "ZZ1 1ZZ|12",
      },
      {
        id: "b",
        name: "Google Maps listing",
        company_number: null,
        google_place_id: "TESTPLACE-B",
        website_domain: null,
        postcode: null,
        address_key: null,
      },
    ]);
  });

  it("the count shown on the screen is every firm ever found for the city, also by earlier searches", async () => {
    fake.db = fakeDb({
      pool_member: [
        { city_key: "madeupton", firm_id: "a", last_seen_run: "run-2" },
        { city_key: "madeupton", firm_id: "gone", last_seen_run: "run-1" },
        { city_key: "elsewhere", firm_id: "z", last_seen_run: "run-2" },
      ],
    });
    expect(await poolCount("madeupton")).toBe(2);
    expect(await poolCount("never searched")).toBe(0);
  });
});

describe("the legal form kept for a company", () => {
  it("is ltd or llp; every other type the register knows is 'other'", () => {
    expect(legalForm("ltd")).toBe("ltd");
    expect(legalForm("llp")).toBe("llp");
    expect(legalForm("plc")).toBe("other");
    expect(legalForm("private-unlimited")).toBe("other");
    expect(legalForm("")).toBe("other");
  });
});
