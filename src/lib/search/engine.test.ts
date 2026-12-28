/**
 * Step engine against the local database: lease, resume, failure, and "one running search per city".
 * Uses a made-up city key and removes its rows afterwards. Skipped when no database is configured.
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { db, must } from "@/lib/db";
import { RetryLater } from "@/lib/sources/http";
import { Fatal, loadRun, runSteps, type Step } from "./engine";
import { cityKey, getSearchRun, runSearchStep, startSearch } from "./index";

for (const file of [".env.development", ".env.local"]) {
  try {
    process.loadEnvFile(file);
    break;
  } catch {
    // no such file: try the next one; with none the database tests are skipped
  }
}
const hasDb = !!process.env.SUPABASE_URL && !!process.env.SUPABASE_SECRET_KEY;
const made: string[] = [];
const newCity = () => {
  const label = `  Made-Up  Testville ${randomUUID().slice(0, 8)} `;
  made.push(cityKey(label));
  return label;
};

afterAll(async () => {
  if (hasDb && made.length) must(await db().from("search_run").delete().in("city_key", made));
});

describe("cityKey", () => {
  it("is lower case, trimmed, single spaces", () => {
    expect(cityKey("  Made-Up   Testville ")).toBe("made-up testville");
  });
});

describe.skipIf(!hasDb)("search run in the database", () => {
  it("a second start for the same city returns the running one", async () => {
    const label = newCity();
    const [a, b] = await Promise.all([
      startSearch(label, "tester-1"),
      startSearch(label.toUpperCase(), "tester-2"),
    ]);
    expect(a.runId).toBe(b.runId);
    expect([a.alreadyRunning, b.alreadyRunning].sort()).toEqual([false, true]);
    const again = await startSearch(label, "tester-1");
    expect(again).toEqual({ runId: a.runId, alreadyRunning: true });
    expect((await getSearchRun(cityKey(label)))?.id).toBe(a.runId);
  });

  it("continues where it stopped and finishes as done", async () => {
    const { runId } = await startSearch(newCity(), "tester");
    const log: string[] = [];
    const counting: Step = async (ctx) => {
      const p = ctx.p as { n?: number };
      p.n = (p.n ?? 0) + 1;
      log.push(`count ${p.n}`);
      await ctx.save(`counted ${p.n}`);
      return p.n >= 3 ? "next" : "more"; // "more" = out of time, call me again
    };
    const last: Step = async () => (log.push("last"), "next");
    const steps: [string, Step][] = [
      ["start", counting],
      ["last", last],
    ];

    expect((await runSteps(steps, runId, 5000)).progress.text).toBe("counted 1");
    expect((await runSteps(steps, runId, 5000)).step).toBe("start");
    const done = await runSteps(steps, runId, 5000);
    expect(done).toMatchObject({ status: "done", step: "done" });
    expect(log).toEqual(["count 1", "count 2", "count 3", "last"]);
    // A finished search does nothing more.
    await runSteps(steps, runId, 5000);
    expect(log.length).toBe(4);
  });

  it("two calls at once do the work once", async () => {
    const { runId } = await startSearch(newCity(), "tester");
    let entered = 0;
    const slow: Step = async () => {
      entered++;
      await new Promise((r) => setTimeout(r, 300));
      return "more";
    };
    await Promise.all([
      runSteps([["start", slow]], runId, 5000),
      runSteps([["start", slow]], runId, 5000),
      runSteps([["start", slow]], runId, 5000),
    ]);
    expect(entered).toBe(1);
    // The lease was given back, so the next call can work.
    await runSteps([["start", slow]], runId, 5000);
    expect(entered).toBe(2);
  });

  it("a worker that died frees the search when its lease runs out", async () => {
    const { runId } = await startSearch(newCity(), "tester");
    must(
      await db()
        .from("search_run")
        .update({
          lease_owner: randomUUID(),
          lease_until: new Date(Date.now() - 1000).toISOString(),
        })
        .eq("id", runId),
    );
    let entered = 0;
    await runSteps([["start", async () => (entered++, "more")]], runId, 5000);
    expect(entered).toBe(1);
  });

  it("a rate limit pauses the search without failing it", async () => {
    const { runId } = await startSearch(newCity(), "tester");
    const run = await runSteps(
      [
        [
          "start",
          async () => {
            throw new RetryLater("rate limit reached, waiting");
          },
        ],
      ],
      runId,
      5000,
    );
    expect(run.status).toBe("running");
    expect(run.progress.text).toContain("Paused");
    expect(run.progress.errors ?? 0).toBe(0);
  });

  it("errors are counted, and five in a row fail the search with the message", async () => {
    const { runId } = await startSearch(newCity(), "tester");
    const broken: [string, Step][] = [
      [
        "start",
        async () => {
          throw new Error("source is down");
        },
      ],
    ];
    for (let i = 0; i < 4; i++)
      expect((await runSteps(broken, runId, 5000)).status).toBe("running");
    expect(await runSteps(broken, runId, 5000)).toMatchObject({
      status: "failed",
      error: "source is down",
    });
  });

  it("a problem that cannot be fixed by trying again fails at once", async () => {
    const { runId } = await startSearch(newCity(), "tester");
    const run = await runSteps(
      [
        [
          "start",
          async () => {
            throw new Fatal("not a place");
          },
        ],
      ],
      runId,
      5000,
    );
    expect(run).toMatchObject({ status: "failed", error: "not a place" });
    expect((await loadRun(runId)).status).toBe("failed");
  });

  it("without the Companies House key the real search fails with a clear message", async () => {
    const before = process.env.COMPANIES_HOUSE_API_KEY;
    process.env.COMPANIES_HOUSE_API_KEY = "";
    try {
      const { runId } = await startSearch(newCity(), "tester");
      const view = await runSearchStep(runId, 5000);
      expect(view.status).toBe("failed");
      expect(view.error).toContain("Companies House API key is missing");
      // After a failed search, the city can be started again.
      expect((await startSearch(view.cityLabel, "tester")).alreadyRunning).toBe(false);
    } finally {
      process.env.COMPANIES_HOUSE_API_KEY = before;
    }
  });
});
