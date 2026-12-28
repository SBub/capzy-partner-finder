import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "@/lib/db";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("must: a failed save is never silent", () => {
  it("returns the rows when the database reported no error", () => {
    expect(must({ data: [{ id: "one" }], error: null })).toEqual([{ id: "one" }]);
  });

  it("throws the database's own message when it reported an error", () => {
    expect(() =>
      must({ data: null, error: { message: "made-up constraint was violated" } }),
    ).toThrow("made-up constraint was violated");
  });

  it("throws even when the database sent rows together with the error", () => {
    expect(() => must({ data: [{ id: "one" }], error: { message: "half of it failed" } })).toThrow(
      "half of it failed",
    );
  });

  it("passes an empty answer through: no rows is not an error", () => {
    expect(must({ data: null, error: null })).toBeNull();
    expect(must({ data: [], error: null })).toEqual([]);
  });
});

describe("db: the client needs both settings", () => {
  it("says which settings are missing instead of failing later with an unclear error", async () => {
    vi.stubEnv("SUPABASE_SECRET_KEY", "");
    const { db } = await import("@/lib/db");
    expect(() => db()).toThrow("SUPABASE_URL and SUPABASE_SECRET_KEY must be set");
  });

  it("refuses a missing address too", async () => {
    vi.stubEnv("SUPABASE_URL", "");
    const { db } = await import("@/lib/db");
    expect(() => db()).toThrow("SUPABASE_URL and SUPABASE_SECRET_KEY must be set");
  });

  it("makes one client and gives the same one every time", async () => {
    const { db } = await import("@/lib/db");
    expect(db()).toBe(db());
  });
});
