import { describe, expect, it, vi } from "vitest";
import { fakeDb } from "../pick/fake-db";
import { practicePlaceId, practicesAmong, siblingsOf } from "./practice";

const fake = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  db: () => fake.db,
}));

const office = (firm_id: string, address_key: string, source = "companies_house") => ({
  firm_id,
  address_key,
  source,
});
const officers = (firm_id: string, ...names: string[]) => ({
  firm_id,
  key: "ch.officers",
  status: "found",
  value: names.map((name) => ({ name, role: "director" })),
  superseded_at: null,
  removed_at: null,
});
const firm = (id: string, google_place_id: string | null = null) => ({ id, google_place_id });

const ADDRESS = "ZZ1 1ZZ|12";

describe("which saved companies are one practice", () => {
  it("the same office and a shared director: one practice", async () => {
    fake.db = fakeDb({
      firm_office: [office("a", ADDRESS), office("b", ADDRESS), office("c", ADDRESS)],
      fact: [
        officers("a", "PLACEHOLDER, Ada"),
        officers("b", "Mrs Ada Placeholder", "SAMPLE, Bo"),
        officers("c", "OTHER, Cy"),
      ],
    });
    const practices = await practicesAmong(["a", "b", "c", "a"]);
    expect(practices.get("a")).toEqual(["a", "b"]);
    expect(practices.get("b")).toEqual(["a", "b"]);
    expect(practices.get("c")).toEqual(["c"]);
  });

  it("an address whose building could not be read is not 'the same office', even with the same director", async () => {
    fake.db = fakeDb({
      firm_office: [office("a", "ZZ1 1ZZ|"), office("b", "ZZ1 1ZZ|")],
      fact: [officers("a", "PLACEHOLDER, Ada"), officers("b", "PLACEHOLDER, Ada")],
    });
    expect((await practicesAmong(["a", "b"])).get("a")).toEqual(["a"]);
  });

  it("only the registered office counts: an area kept for a map listing does not", async () => {
    fake.db = fakeDb({
      firm_office: [
        office("a", "area:madeupton", "google_places"),
        office("b", "area:madeupton", "google_places"),
        office("c", ADDRESS, "google_places"),
        office("d", ADDRESS),
      ],
      fact: [
        officers("a", "PLACEHOLDER, Ada"),
        officers("b", "PLACEHOLDER, Ada"),
        officers("c", "PLACEHOLDER, Ada"),
        officers("d", "PLACEHOLDER, Ada"),
      ],
    });
    const practices = await practicesAmong(["a", "b", "c", "d"]);
    expect([...practices.values()].every((ids) => ids.length === 1)).toBe(true);
  });

  it("a director list that was replaced or removed by a check is not used", async () => {
    fake.db = fakeDb({
      firm_office: [office("a", ADDRESS), office("b", ADDRESS)],
      fact: [
        officers("a", "PLACEHOLDER, Ada"),
        { ...officers("b", "PLACEHOLDER, Ada"), superseded_at: "2000-01-01T00:00:00Z" },
        officers("b", "SAMPLE, Bo"),
      ],
    });
    expect((await practicesAmong(["a", "b"])).get("a")).toEqual(["a"]);
  });
});

describe("the other companies of a firm's practice", () => {
  const world = () =>
    fakeDb({
      firm_office: [
        office("a", ADDRESS),
        office("b", ADDRESS),
        office("c", ADDRESS),
        office("far", "ZZ9 9ZZ|1"),
      ],
      fact: [
        officers("a", "PLACEHOLDER, Ada"),
        officers("b", "PLACEHOLDER, Ada"),
        officers("c", "OTHER, Cy"),
        officers("far", "PLACEHOLDER, Ada"),
      ],
    });

  it("are the ones at its address that share a person with it", async () => {
    fake.db = world();
    expect(await siblingsOf("a")).toEqual(["b"]);
    expect(await siblingsOf("c")).toEqual([]);
    expect(await siblingsOf("far")).toEqual([]);
  });

  it("a firm without a registered office has none", async () => {
    fake.db = world();
    expect(await siblingsOf("unknown")).toEqual([]);
  });
});

describe("the map listing of a firm's practice", () => {
  const world = (firms: { id: string; google_place_id: string | null }[]) =>
    fakeDb({
      firm: firms,
      firm_office: [
        office("a", ADDRESS),
        office("b", ADDRESS),
        office("c", ADDRESS),
        office("x", ADDRESS),
      ],
      fact: [
        officers("a", "PLACEHOLDER, Ada"),
        officers("b", "PLACEHOLDER, Ada"),
        officers("c", "PLACEHOLDER, Ada"),
        officers("x", "OTHER, Cy"),
      ],
    });

  it("is the firm's own listing when it has one", async () => {
    fake.db = world([firm("a", "TESTPLACE-A"), firm("b", "TESTPLACE-B")]);
    expect(await practicePlaceId("a")).toBe("TESTPLACE-A");
  });

  it("otherwise the listing of a sister company, always the same one", async () => {
    fake.db = world([
      firm("a"),
      firm("c", "TESTPLACE-C"),
      firm("b", "TESTPLACE-B"),
      firm("x", "TESTPLACE-X"),
    ]);
    expect(await practicePlaceId("a")).toBe("TESTPLACE-B");
  });

  it("never the listing of another firm that only shares the address", async () => {
    fake.db = world([firm("a"), firm("b"), firm("c"), firm("x", "TESTPLACE-X")]);
    expect(await practicePlaceId("a")).toBeNull();
  });

  it("an unknown firm has none", async () => {
    fake.db = world([firm("b", "TESTPLACE-B")]);
    expect(await practicePlaceId("a")).toBeNull();
  });
});
