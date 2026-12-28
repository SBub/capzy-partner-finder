import { describe, expect, it, vi } from "vitest";
import { fakeDb } from "../pick/fake-db";
import { getPracticeState } from "./practice";

const fake = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  db: () => fake.db,
}));

const row = (o: Record<string, unknown> = {}) => ({
  asked_firm_id: "f1",
  firm_id: "f1",
  status: "no_answer",
  changed_at: "2000-01-01T10:00:00Z",
  reserved_by: null,
  reserved_until: null,
  practice_size: 1,
  ...o,
});

describe("the state of a firm's practice", () => {
  it("a firm without any status yet has none", async () => {
    fake.db = fakeDb({ firm: [] }, { practice_status: () => [] });
    expect(await getPracticeState("f1")).toBeNull();
    fake.db = fakeDb({ firm: [] }, { practice_status: () => null });
    expect(await getPracticeState("f1")).toBeNull();
  });

  it("when the state is the firm's own, no other company is named", async () => {
    fake.db = fakeDb(
      { firm: [{ id: "f1", name: "Made-Up Firm" }] },
      { practice_status: () => [row()] },
    );
    expect(await getPracticeState("f1")).toMatchObject({
      firmId: "f1",
      name: null,
      status: "no_answer",
      size: 1,
      changedAt: "2000-01-01T10:00:00Z",
    });
  });

  it("when a sister company holds the state, it is named so the screen can point at it", async () => {
    fake.db = fakeDb(
      {
        firm: [
          { id: "f1", name: "Made-Up Firm" },
          { id: "f2", name: "Made-Up Sister" },
        ],
      },
      {
        practice_status: () => [
          row({
            firm_id: "f2",
            reserved_by: "Robin #0a0a0a",
            reserved_until: "2000-01-01T11:00:00Z",
            practice_size: 2,
          }),
        ],
      },
    );
    expect(await getPracticeState("f1")).toMatchObject({
      firmId: "f2",
      name: "Made-Up Sister",
      reservedBy: "Robin #0a0a0a",
      reservedUntil: "2000-01-01T11:00:00Z",
      size: 2,
    });
  });

  it("asks the database about the firm that was opened", async () => {
    const asked: unknown[] = [];
    fake.db = fakeDb(
      { firm: [] },
      { practice_status: (args) => (asked.push(args.p_firm_id), [row({ firm_id: "f9" })]) },
    );
    expect((await getPracticeState("f9"))?.name).toBeNull();
    expect(asked).toEqual(["f9"]);
  });
});
