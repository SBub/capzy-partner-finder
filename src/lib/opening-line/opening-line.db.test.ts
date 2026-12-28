import { afterAll, describe, expect, it } from "vitest";
import { db, must } from "../db";
import type { ModelClient } from "../extract/model";
import { sha256 } from "../extract/text";
import { FACT } from "../facts";
import { testWorld } from "../pick/test-db";
import { writeOpeningLine } from "./index";

// Against the local database, with a made-up firm and a made-up page: the line is saved as a
// website fact, and the database itself refuses an opening line whose quote is not on the page.
const world = testWorld();
afterAll(() => world.cleanup());

const QUOTE =
  "We prepare cash flow forecasts and management accounts for owner-managed businesses.";
const STATEMENT =
  "I saw on your website that you prepare cash flow forecasts for owner-managed businesses.";
const TEXT = `Fernwhistle Books and Tax\n${QUOTE}`;

async function firmWithPage() {
  const firmId = await world.firm({ domain: null });
  const page = must(
    await db()
      .from("page_snapshot")
      .insert({
        firm_id: firmId,
        url: "https://fernwhistle-made-up.example/",
        content_text: TEXT,
        content_hash: sha256(TEXT),
        fetched_at: "2026-01-01T00:00:00Z",
      })
      .select("id")
      .single(),
  ) as { id: string };
  return { firmId, pageId: page.id };
}
function model(answer: unknown) {
  const state = { calls: 0 };
  const client: ModelClient = async () => {
    state.calls += 1;
    return { ok: true, text: JSON.stringify(answer) };
  };
  return { client, state };
}
const saved = async (firmId: string) =>
  must(
    await db()
      .from("fact")
      .select("status, value, quote, source, source_url, page_snapshot_id, superseded_at")
      .eq("firm_id", firmId)
      .eq("key", FACT.webOpeningLine),
  ) as Record<string, unknown>[];

describe("the opening line in the database", () => {
  it("is saved once as a website fact with its quote and page, and a repeat asks nothing", async () => {
    const { firmId, pageId } = await firmWithPage();
    const { client, state } = model({
      none: false,
      quote: QUOTE,
      page: 1,
      statement: STATEMENT,
      situation: "cash_flow",
    });
    expect(await writeOpeningLine(firmId, { model: client })).toMatchObject({
      kind: "line",
      saved: true,
    });
    expect(await writeOpeningLine(firmId, { model: client })).toEqual({ firmId, kind: "already" });
    expect(state.calls).toBe(1);
    expect(await saved(firmId)).toEqual([
      {
        status: "found",
        value: expect.stringMatching(
          /^I saw on your website that you prepare cash flow forecasts for owner-managed businesses\. When a forecast for one of your clients shows .+\?$/,
        ),
        quote: QUOTE,
        source: "website",
        source_url: "https://fernwhistle-made-up.example/",
        page_snapshot_id: pageId,
        superseded_at: null,
      },
    ]);
  });

  it("is replaced by a new answer, with the old one kept as replaced", async () => {
    const { firmId } = await firmWithPage();
    await writeOpeningLine(firmId, {
      model: model({
        none: false,
        quote: QUOTE,
        page: 1,
        statement: STATEMENT,
        situation: "cash_flow",
      }).client,
    });
    const none = model({ none: true, quote: "", page: 0, statement: "", situation: "" }).client;
    expect(await writeOpeningLine(firmId, { model: none, replace: true })).toMatchObject({
      kind: "none",
      saved: true,
    });
    const rows = await saved(firmId);
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.superseded_at === null)).toMatchObject([
      { status: "not_found", value: null, quote: null },
    ]);
  });

  it("cannot be saved with a quote that is not on the firm's page: the database refuses it", async () => {
    const { firmId, pageId } = await firmWithPage();
    const { error } = await db().rpc("save_website_facts", {
      p_firm_id: firmId,
      p_facts: [
        {
          key: FACT.webOpeningLine,
          status: "found",
          value: expect.stringMatching(
            /^I saw on your website that you prepare cash flow forecasts for owner-managed businesses\. When a forecast for one of your clients shows .+\?$/,
          ),
          source_url: "https://fernwhistle-made-up.example/",
          quote: "We prepare cash flow forecasts for growing manufacturers.",
          page_snapshot_id: pageId,
          fetched_at: "2026-01-01T00:00:00Z",
        },
      ],
      p_size_label: "not_confirmed",
    });
    expect(error?.message).toMatch(/quote_not_on_page/);
    expect(await saved(firmId)).toEqual([]);
  });
});
