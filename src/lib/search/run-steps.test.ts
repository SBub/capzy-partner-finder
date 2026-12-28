import { describe, expect, it, vi } from "vitest";
import { RetryLater } from "@/lib/sources/http";
import { fakeDb } from "../pick/fake-db";
import { Fatal, runSteps, type Run, type Step } from "./engine";

const fake = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  db: () => fake.db,
}));

type Row = Run & { lease_owner: string | null; lease_until: string | null; finished_at?: string };

/** One saved search in a made-up database. `claim` stands for the database function that hands out the lease. */
function world(o: Partial<Row> = {}, canClaim = true) {
  const row = {
    id: "run-1",
    city_key: "made upton",
    city_label: "Made Upton",
    status: "running",
    step: "one",
    progress: {},
    missing_sources: [],
    error: null,
    lease_owner: null,
    lease_until: null,
    ...o,
  } as Row;
  fake.db = fakeDb(
    { search_run: [row as unknown as Record<string, unknown>] },
    {
      claim_search_run: (args) => {
        if (!canClaim) return [];
        row.lease_owner = args.p_owner as string;
        return [{ ...row }];
      },
    },
  );
  return row;
}

const next: Step = async () => "next";
const more: Step = async () => "more";

describe("running a search in small steps", () => {
  it("goes through the steps in order and ends as done, with the lease given back", async () => {
    const row = world();
    const seen: string[] = [];
    const step =
      (name: string): Step =>
      async (ctx) => {
        seen.push(name);
        await ctx.save(`did ${name}`);
        return "next";
      };
    const run = await runSteps(
      [
        ["one", step("one")],
        ["two", step("two")],
      ],
      "run-1",
      5_000,
    );
    expect(seen).toEqual(["one", "two"]);
    expect(run).toMatchObject({ status: "done", step: "done" });
    expect(row).toMatchObject({
      status: "done",
      step: "done",
      lease_owner: null,
      lease_until: null,
      progress: { text: "did two" },
    });
    expect(row.finished_at).toBeTruthy();
  });

  it("a step that needs more time keeps the search running on that step, and frees it for the next call", async () => {
    const row = world();
    const run = await runSteps(
      [
        ["one", more],
        ["two", next],
      ],
      "run-1",
      5_000,
    );
    expect(run).toMatchObject({ status: "running", step: "one" });
    expect(row.lease_owner).toBeNull();
  });

  it("continues from the saved step, not from the first one", async () => {
    world({ step: "two" });
    const seen: string[] = [];
    const run = await runSteps(
      [
        ["one", async () => (seen.push("one"), "next")],
        ["two", async () => (seen.push("two"), "next")],
      ],
      "run-1",
      5_000,
    );
    expect(seen).toEqual(["two"]);
    expect(run.status).toBe("done");
  });

  it("with no time left it still finishes the step it is on, then stops before the next", async () => {
    const row = world();
    const seen: string[] = [];
    await runSteps(
      [
        ["one", async () => (seen.push("one"), "next")],
        ["two", async () => (seen.push("two"), "next")],
      ],
      "run-1",
      0,
    );
    expect(seen).toEqual(["one"]);
    expect(row).toMatchObject({ status: "running", step: "two", lease_owner: null });
  });

  it("every call does at least one piece of work, even when its time is already over", async () => {
    world();
    const answers: boolean[] = [];
    await runSteps(
      [["one", async (ctx) => (answers.push(ctx.outOfTime(), ctx.outOfTime()), "more")]],
      "run-1",
      0,
    );
    expect(answers).toEqual([false, true]);
  });

  it("when another worker holds the search, nothing is done", async () => {
    const row = world({ progress: { text: "theirs" } }, false);
    let worked = false;
    const run = await runSteps([["one", async () => ((worked = true), "next")]], "run-1", 5_000);
    expect(worked).toBe(false);
    expect(run.progress.text).toBe("theirs");
    expect(row.status).toBe("running");
  });

  it("a worker that lost its lease stops without writing over the new owner's work", async () => {
    const row = world();
    const run = await runSteps(
      [
        [
          "one",
          async (ctx) => {
            row.lease_owner = "someone-else";
            row.progress = { text: "theirs" };
            await ctx.save("mine");
            return "next";
          },
        ],
      ],
      "run-1",
      5_000,
    );
    expect(row).toMatchObject({
      status: "running",
      step: "one",
      lease_owner: "someone-else",
      progress: { text: "theirs" },
    });
    expect(run.progress.text).toBe("theirs");
  });
});

describe("when a step fails", () => {
  const failing: Step = async () => {
    throw new Error("made-up failure");
  };

  it("the error is counted and kept, and the search stays running for another try", async () => {
    const row = world();
    const run = await runSteps([["one", failing]], "run-1", 5_000);
    expect(run).toMatchObject({
      status: "running",
      step: "one",
      progress: { errors: 1, lastError: "made-up failure" },
    });
    expect(row.lease_owner).toBeNull();
  });

  it("five failures in a row end the search as failed, with the message", async () => {
    const row = world();
    for (let i = 0; i < 4; i++)
      expect((await runSteps([["one", failing]], "run-1", 5_000)).status).toBe("running");
    const run = await runSteps([["one", failing]], "run-1", 5_000);
    expect(run).toMatchObject({
      status: "failed",
      error: "made-up failure",
      progress: { errors: 5 },
    });
    expect(row.finished_at).toBeTruthy();
  });

  it("a step that works again wipes the count", async () => {
    const row = world({ progress: { errors: 4, lastError: "earlier" } });
    await runSteps([["one", more]], "run-1", 5_000);
    expect(row.progress).toEqual({ errors: 0 });
  });

  it("a rate limit pauses the search: not an error, not counted", async () => {
    world({ progress: { errors: 4 } });
    const run = await runSteps(
      [
        [
          "one",
          async () => {
            throw new RetryLater("made-up source: rate limit reached, waiting");
          },
        ],
      ],
      "run-1",
      5_000,
    );
    expect(run).toMatchObject({
      status: "running",
      error: null,
      progress: { errors: 4, text: "Paused: made-up source: rate limit reached, waiting" },
    });
  });

  it("a problem that trying again cannot fix fails the search at once", async () => {
    world();
    const run = await runSteps(
      [
        [
          "one",
          async () => {
            throw new Fatal("made-up missing key");
          },
        ],
      ],
      "run-1",
      5_000,
    );
    expect(run).toMatchObject({
      status: "failed",
      error: "made-up missing key",
      progress: { errors: 1 },
    });
  });

  it("a saved step this code does not know fails the search with its name", async () => {
    world({ step: "renamed_step" });
    const run = await runSteps([["one", next]], "run-1", 5_000);
    expect(run).toMatchObject({ status: "failed", error: 'Unknown search step "renamed_step"' });
  });
});
