import { describe, expect, it, vi } from "vitest";
import { FACT } from "@/lib/facts";
import { fakeDb } from "../pick/fake-db";
import { START_WITH, getFirmsHeader } from "./firms-header";

const fake = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  db: () => fake.db,
}));

// Made-up firms in a made-up city. Rows are shaped as the database returns them with their joins.
type Row = Record<string, unknown>;
const CITY = "testcity";

const fact = (firmId: string, key: string, more: Row = {}): Row => ({
  id: `${firmId}-${key}`,
  firm_id: firmId,
  key,
  status: "found",
  value: "07000 000000",
  source_url: `https://${firmId}.example/contact`,
  quote: "made-up words",
  superseded_at: null,
  removed_at: null,
  ...more,
});
const lineFact = (firmId: string, more: Row = {}): Row =>
  fact(firmId, FACT.webOpeningLine, {
    value: `Line for ${firmId}.`,
    quote: `Quote of ${firmId}`,
    ...more,
  });
const pooled = (firmId: string, more: { pages?: number; facts?: Row[]; city?: string } = {}) => ({
  city_key: more.city ?? CITY,
  firm_id: firmId,
  firm: {
    page_snapshot: Array.from({ length: more.pages ?? 0 }, (_, index) => ({
      id: `${firmId}-${index}`,
    })),
    fact: more.facts ?? [],
  },
});
const member = (firmId: string, position: number, group: Row = {}): Row => ({
  firm_id: firmId,
  position,
  firm: { name: `TEST FIRM ${firmId.toUpperCase()} LTD` },
  firm_group: { city_key: CITY, is_demo: false, seq: 1, ...group },
});
const tables = (more: Partial<Record<string, Row[]>> = {}): Record<string, Row[]> => ({
  pool_member: [],
  group_member: [],
  fact: [],
  ...more,
});

describe("the numbers above the Firms list", () => {
  it("is nothing for a city with no list, and an example list is not a list", async () => {
    fake.db = fakeDb(tables({ pool_member: [pooled("a")] }));
    expect(await getFirmsHeader(CITY)).toBeNull();
    fake.db = fakeDb(tables({ group_member: [member("a", 1, { is_demo: true })] }));
    expect(await getFirmsHeader(CITY)).toBeNull();
  });

  it("counts the firms on the newest list of the city, not an older list or another city's", async () => {
    fake.db = fakeDb(
      tables({
        group_member: [
          member("old1", 1),
          member("old2", 2),
          member("old3", 3),
          member("a", 1, { seq: 2 }),
          member("b", 2, { seq: 2 }),
          member("elsewhere", 1, { city_key: "othercity", seq: 9 }),
        ],
      }),
    );
    expect((await getFirmsHeader(CITY))?.onList).toBe(2);
  });

  it("counts the firms found for this city only", async () => {
    fake.db = fakeDb(
      tables({
        group_member: [member("a", 1)],
        pool_member: [pooled("a"), pooled("b"), pooled("c"), pooled("z", { city: "othercity" })],
      }),
    );
    expect((await getFirmsHeader(CITY))?.found).toBe(3);
  });

  it("counts a website as read when a page of it is saved, once per firm", async () => {
    fake.db = fakeDb(
      tables({
        group_member: [member("a", 1)],
        pool_member: [
          pooled("a", { pages: 4 }),
          pooled("b", { pages: 1 }),
          pooled("c"),
          pooled("z", { pages: 2, city: "othercity" }),
        ],
      }),
    );
    expect((await getFirmsHeader(CITY))?.websitesRead).toBe(2);
  });

  it("counts a firm with a number on its website or on its map listing, once per firm", async () => {
    fake.db = fakeDb(
      tables({
        group_member: [member("a", 1)],
        pool_member: [
          pooled("website", { facts: [fact("website", FACT.webPhone)] }),
          pooled("listing", {
            facts: [fact("listing", FACT.callable, { value: { via: "map_listing" } })],
          }),
          pooled("both", {
            facts: [fact("both", FACT.webPhone), fact("both", FACT.callable)],
          }),
          // Looked for and not found, on the website and on the listing.
          pooled("none", {
            facts: [
              fact("none", FACT.webPhone, { status: "not_found", value: null }),
              fact("none", FACT.callable, { status: "not_found", value: { via: "none" } }),
            ],
          }),
          // An old answer that was replaced, and one that was removed, are not a number.
          pooled("replaced", {
            facts: [fact("replaced", FACT.webPhone, { superseded_at: "2000-01-02T00:00:00Z" })],
          }),
          pooled("removed", {
            facts: [fact("removed", FACT.webPhone, { removed_at: "2000-01-02T00:00:00Z" })],
          }),
          // Another found fact is not a phone number.
          pooled("other", { facts: [fact("other", FACT.webUrl)] }),
          pooled("nothing"),
          pooled("elsewhere", { city: "othercity", facts: [fact("elsewhere", FACT.webPhone)] }),
        ],
      }),
    );
    expect((await getFirmsHeader(CITY))?.withNumber).toBe(3);
  });
});

describe("the firms to start with", () => {
  const list = (count: number) =>
    Array.from({ length: count }, (_, index) => member(`f${index + 1}`, index + 1));

  it("are the first five of the list that have an opening line, in list order", async () => {
    fake.db = fakeDb(
      tables({
        // Saved out of order on purpose.
        group_member: list(8).reverse(),
        fact: ["f8", "f7", "f6", "f5", "f4", "f2", "f1"].map((id) => lineFact(id)),
      }),
    );
    const header = await getFirmsHeader(CITY);
    expect(header?.onList).toBe(8);
    expect(header?.startWith).toHaveLength(START_WITH);
    // Firm 3 has no line: the strip goes on to the next firm and keeps each firm's own place.
    expect(header?.startWith.map((firm) => firm.position)).toEqual([1, 2, 4, 5, 6]);
    expect(header?.startWith[0]).toEqual({
      firmId: "f1",
      position: 1,
      name: "TEST FIRM F1 LTD",
      line: "Line for f1.",
      quote: "Quote of f1",
    });
  });

  it("are fewer when fewer firms have a line, and none when no firm has one", async () => {
    fake.db = fakeDb(tables({ group_member: list(6), fact: [lineFact("f4"), lineFact("f2")] }));
    expect((await getFirmsHeader(CITY))?.startWith.map((firm) => firm.firmId)).toEqual([
      "f2",
      "f4",
    ]);
    fake.db = fakeDb(tables({ group_member: list(6) }));
    const header = await getFirmsHeader(CITY);
    expect(header?.startWith).toEqual([]);
    expect(header?.onList).toBe(6);
  });

  it("leave out what the firm page would not show: nothing suitable, no quote, replaced, removed", async () => {
    fake.db = fakeDb(
      tables({
        group_member: list(6),
        fact: [
          lineFact("f1", { status: "not_found", value: null, quote: null }),
          lineFact("f2", { quote: null }),
          lineFact("f3", { superseded_at: "2000-01-02T00:00:00Z" }),
          lineFact("f4", { removed_at: "2000-01-02T00:00:00Z" }),
          lineFact("f5"),
          // A line of a firm that is not on this list is never shown.
          lineFact("stranger"),
          // Another fact of a list firm is not an opening line.
          fact("f6", FACT.webPhone),
        ],
      }),
    );
    expect((await getFirmsHeader(CITY))?.startWith.map((firm) => firm.firmId)).toEqual(["f5"]);
  });

  it("carry no phone number and no address of the source page", async () => {
    fake.db = fakeDb(tables({ group_member: list(1), fact: [lineFact("f1")] }));
    const [first] = (await getFirmsHeader(CITY))?.startWith ?? [];
    expect(Object.keys(first).sort()).toEqual(["firmId", "line", "name", "position", "quote"]);
  });
});
