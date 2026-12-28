import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "../../../tests/setup/fake-db";
import type { ModelClient } from "../extract/model";
import { FACT } from "../facts";

let database: FakeDb;
vi.mock("../db", async (original) => ({
  ...(await original<typeof import("../db")>()),
  db: () => database.client,
}));

const { listFirmIds, writeOpeningLine, writeOpeningLinesStep } = await import("./index");

// Everything here is made up: three firms on the list of a made-up place, one of them with no saved page.
const CITY = "zz-test-place";
const QUOTE =
  "We prepare cash flow forecasts and management accounts for owner-managed businesses.";
const STATEMENT =
  "I saw on your website that you prepare cash flow forecasts for owner-managed businesses.";
const firm = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const page = (n: number) => `00000000-0000-4000-8000-0000000000a${n}`;

type Row = Record<string, unknown>;
/** What the real function does, in memory: the old answer is marked as replaced, the new one is added. */
const saveWebsiteFacts = (args: Row, tables: Record<string, Row[]>) => {
  for (const f of args.p_facts as Row[]) {
    for (const old of tables.fact)
      if (old.firm_id === args.p_firm_id && old.key === f.key && old.superseded_at === null)
        old.superseded_at = "2026-01-02T00:00:00Z";
    tables.fact.push({
      ...f,
      firm_id: args.p_firm_id,
      source: "website",
      superseded_at: null,
      removed_at: null,
    });
  }
  return null;
};

function world() {
  return fakeDb(
    {
      firm: [1, 2, 3].map((n) => ({ id: firm(n), name: `TEST Firm ${n}`, size_label: "solo" })),
      firm_group: [{ id: "g1", city_key: CITY, seq: 1, is_demo: false }],
      group_member: [1, 2, 3].map((n) => ({ group_id: "g1", firm_id: firm(n), position: n })),
      page_snapshot: [1, 2].map((n) => ({
        id: page(n),
        firm_id: firm(n),
        url: `https://made-up-firm-${n}.example/`,
        content_text: `TEST Firm ${n}\n${QUOTE}`,
        fetched_at: "2026-01-01T00:00:00Z",
      })),
      fact: [],
    },
    { save_website_facts: saveWebsiteFacts },
  );
}

function countingModel(
  answer: unknown = {
    none: false,
    quote: QUOTE,
    page: 1,
    statement: STATEMENT,
    situation: "cash_flow",
  },
) {
  const state = { calls: 0 };
  const model: ModelClient = async () => {
    state.calls += 1;
    return { ok: true, text: JSON.stringify(answer), costUsd: 0.001 };
  };
  return { model, state };
}
const lines = () => database.tables.fact.filter((f) => f.key === FACT.webOpeningLine);

beforeEach(() => {
  database = world();
});

describe("the opening lines step of the city search", () => {
  it("writes a line for every list firm with a saved page, as a website fact with its quote and page", async () => {
    const { model, state } = countingModel();
    const step = await writeOpeningLinesStep(CITY, 60_000, { model });
    expect(step).toMatchObject({ written: 2, left: 0 });
    expect(step.costUsd).toBeCloseTo(0.002);
    expect(state.calls).toBe(2);
    expect(lines()).toHaveLength(2);
    expect(lines()[0]).toMatchObject({
      firm_id: firm(1),
      key: "web.opening_line",
      status: "found",
      value: expect.stringMatching(
        /^I saw on your website that you prepare cash flow forecasts for owner-managed businesses\. When a forecast for one of your clients shows .+\?$/,
      ),
      quote: QUOTE,
      page_snapshot_id: page(1),
      source_url: "https://made-up-firm-1.example/",
      // The date of the fact is the date the page was fetched.
      fetched_at: "2026-01-01T00:00:00Z",
    });
    expect(database.rpcCalls.map((c) => c.name)).toEqual([
      "save_website_facts",
      "save_website_facts",
    ]);
  });

  it("is safe to repeat: a second run asks the model nothing and writes nothing", async () => {
    const { model, state } = countingModel();
    await writeOpeningLinesStep(CITY, 60_000, { model });
    const again = await writeOpeningLinesStep(CITY, 60_000, { model });
    expect(again).toEqual({ written: 0, left: 0, costUsd: 0 });
    expect(state.calls).toBe(2);
    expect(lines()).toHaveLength(2);
    expect(await writeOpeningLine(firm(1), { model })).toEqual({
      firmId: firm(1),
      kind: "already",
    });
  });

  it("gives a firm with no saved page no line, and never asks the model about it", async () => {
    const { model, state } = countingModel();
    expect(await writeOpeningLine(firm(3), { model })).toEqual({
      firmId: firm(3),
      kind: "no_pages",
    });
    expect(state.calls).toBe(0);
    expect(lines()).toHaveLength(0);
  });

  it("remembers 'nothing suitable', so the firm is not paid for again", async () => {
    const { model, state } = countingModel({
      none: true,
      quote: "",
      page: 0,
      statement: "",
      situation: "",
    });
    await writeOpeningLinesStep(CITY, 60_000, { model });
    expect(lines().map((f) => [f.status, f.value, f.quote])).toEqual([
      ["not_found", null, null],
      ["not_found", null, null],
    ]);
    await writeOpeningLinesStep(CITY, 60_000, { model });
    expect(state.calls).toBe(2);
  });

  it("stops when its time is up and says how many firms are left; the next call finishes", async () => {
    const { model } = countingModel();
    const first = await writeOpeningLinesStep(CITY, 0, { model });
    expect(first).toMatchObject({ written: 1, left: 1 });
    const second = await writeOpeningLinesStep(CITY, 0, { model });
    expect(second).toMatchObject({ written: 1, left: 0 });
    expect(lines()).toHaveLength(2);
  });

  it("saves nothing when the model cannot be reached, and does not keep the caller asking", async () => {
    const model: ModelClient = async () => ({ ok: false, reason: "TEST down" });
    expect(await writeOpeningLinesStep(CITY, 60_000, { model })).toEqual({
      written: 0,
      left: 0,
      costUsd: 0,
    });
    expect(lines()).toHaveLength(0);
  });

  it("saves nothing in a dry run, and writes again only when replacing is asked for", async () => {
    const { model, state } = countingModel();
    const dry = await writeOpeningLine(firm(1), { model, dryRun: true });
    expect(dry).toMatchObject({
      kind: "line",
      saved: false,
      line: expect.stringContaining(STATEMENT),
    });
    expect(lines()).toHaveLength(0);
    await writeOpeningLine(firm(1), { model });
    await writeOpeningLine(firm(1), { model, replace: true });
    expect(state.calls).toBe(3);
    expect(lines().filter((f) => f.superseded_at === null)).toHaveLength(1);
    expect(lines()).toHaveLength(2);
  });

  it("works on list firms only, in list order", async () => {
    database.tables.firm.push({ id: firm(9), name: "TEST Not on a list", size_label: "solo" });
    expect(await listFirmIds(CITY)).toEqual([firm(1), firm(2), firm(3)]);
    expect(await listFirmIds("zz-another-place")).toEqual([]);
  });
});
