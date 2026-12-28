import { describe, expect, it, vi } from "vitest";
import { fakeDb } from "../pick/fake-db";
import { cityKey, getSearchRun, startSearch } from "./index";

const fake = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  db: () => fake.db,
}));

describe("the key of a typed city", () => {
  it("is the same however it was typed: case, spaces around and between", () => {
    expect(cityKey("  Made   Upton ")).toBe("made upton");
    expect(cityKey("MADE UPTON")).toBe(cityKey("made\tupton"));
  });

  it("is empty for nothing but spaces", () => {
    expect(cityKey("   ")).toBe("");
  });
});

describe("starting a search", () => {
  it("needs a city name, and asks the database nothing without one", async () => {
    fake.db = {
      from: () => {
        throw new Error("the database was asked");
      },
    };
    await expect(startSearch("   ", "Robin #0a0a0a")).rejects.toThrow("Type a city name");
  });

  it("returns the search already running for this city instead of starting a second one", async () => {
    fake.db = fakeDb({
      search_run: [
        { id: "run-done", city_key: "made upton", status: "done" },
        { id: "run-1", city_key: "made upton", status: "running" },
        { id: "run-x", city_key: "elsewhere", status: "running" },
      ],
    });
    expect(await startSearch(" Made  Upton", "Robin #0a0a0a")).toEqual({
      runId: "run-1",
      alreadyRunning: true,
    });
  });
});

describe("the latest search of a city, as the screen shows it", () => {
  const run = (o: Record<string, unknown>) => ({
    id: "run-1",
    city_key: "made upton",
    city_label: "Made Upton",
    status: "done",
    step: "done",
    progress: { text: "Search finished" },
    missing_sources: [],
    error: null,
    started_at: "2000-01-01T00:00:00Z",
    ...o,
  });
  const pool = [
    { city_key: "made upton", firm_id: "a" },
    { city_key: "made upton", firm_id: "b" },
    { city_key: "elsewhere", firm_id: "z" },
  ];

  it("a city never searched is null", async () => {
    fake.db = fakeDb({ search_run: [run({ city_key: "elsewhere" })], pool_member: pool });
    expect(await getSearchRun("made upton")).toBeNull();
  });

  it("is the newest one, with the number of firms found for the city", async () => {
    fake.db = fakeDb({
      search_run: [
        run({ id: "old", started_at: "2000-01-01T00:00:00Z", progress: { text: "old text" } }),
        run({ id: "new", started_at: "2000-01-02T00:00:00Z", missing_sources: ["google_places"] }),
      ],
      pool_member: pool,
    });
    expect(await getSearchRun("made upton")).toEqual({
      id: "new",
      cityKey: "made upton",
      cityLabel: "Made Upton",
      status: "done",
      step: "done",
      progressText: "Search finished",
      firmsInPool: 2,
      missingSources: ["google_places"],
      error: null,
    });
  });

  it("a search that has not written anything yet says 'Starting' while it runs, and nothing once it stopped", async () => {
    fake.db = fakeDb({
      search_run: [run({ status: "running", step: "start", progress: {}, missing_sources: null })],
      pool_member: [],
    });
    expect(await getSearchRun("made upton")).toMatchObject({
      progressText: "Starting",
      firmsInPool: 0,
      missingSources: [],
    });
    fake.db = fakeDb({
      search_run: [run({ status: "failed", progress: null, error: "made-up failure" })],
      pool_member: [],
    });
    expect(await getSearchRun("made upton")).toMatchObject({
      progressText: "",
      error: "made-up failure",
    });
  });
});
