import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "../pick/fake-db";
import { getCall, getListRules } from "./calls";

const fake = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  db: () => fake.db,
}));

afterEach(() => vi.useRealTimers());

describe("the call page", () => {
  const call = {
    id: "c1",
    firm_id: "f1",
    actor: "Robin #0a0a0a",
    script_version: 2,
    recording: "agreed",
    is_simulated: false,
    started_at: "2000-01-01T10:00:00Z",
    ended_at: null,
    result: null,
    main_doubt: null,
  };

  it("an unknown call is null", async () => {
    fake.db = fakeDb({ sales_call: [], firm: [], script_version: [], firm_status: [] });
    expect(await getCall("c1")).toBeNull();
  });

  it("shows the script version the call was made with, not the newest one", async () => {
    fake.db = fakeDb({
      sales_call: [call],
      firm: [{ id: "f1", name: "Made-Up Firm" }],
      script_version: [
        { version: 1, content: { title: "one" } },
        { version: 2, content: { title: "two" } },
        { version: 3, content: { title: "three" } },
      ],
      firm_status: [{ firm_id: "f1", callback_at: "2000-02-01T09:00:00Z" }],
    });
    expect(await getCall("c1")).toMatchObject({
      firmId: "f1",
      firmName: "Made-Up Firm",
      scriptVersion: 2,
      script: { title: "two" },
      callbackAt: "2000-02-01T09:00:00Z",
      recording: "agreed",
    });
  });

  it("still opens when the firm row, the script or the status is gone", async () => {
    fake.db = fakeDb({ sales_call: [call], firm: [], script_version: [], firm_status: [] });
    expect(await getCall("c1")).toMatchObject({
      firmName: "this firm",
      script: null,
      callbackAt: null,
    });
  });
});

describe("the list rules in force", () => {
  it("are the highest version", async () => {
    const row = (version: number) => ({
      version,
      settings: { v: version },
      change_summary: `change ${version}`,
      approved_by: "Sam #1b1b1b",
      approved_at: "2000-01-01T00:00:00Z",
    });
    fake.db = fakeDb({ list_rules_version: [row(1), row(3), row(2)] });
    expect(await getListRules()).toEqual({
      version: 3,
      settings: { v: 3 },
      changeSummary: "change 3",
      approvedBy: "Sam #1b1b1b",
      approvedAt: "2000-01-01T00:00:00Z",
    });
    fake.db = fakeDb({ list_rules_version: [] });
    expect(await getListRules()).toBeNull();
  });
});
