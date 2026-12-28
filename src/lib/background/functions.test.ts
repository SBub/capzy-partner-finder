import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as route from "@/app/api/inngest/route";
import { analyseTranscriptFunction, checkSuggestionsFunction, functions } from "./functions";

let outcome: string;
const calls: string[] = [];
vi.mock("../learning/analyse", () => ({
  analyseTranscript: async (id: string) => (calls.push(`analyse ${id}`), outcome),
}));
vi.mock("../learning/proposals", () => ({
  runSuggestionCheck: async (id: string) => (calls.push(`check ${id}`), outcome),
}));
vi.mock("./due", async (original) => ({
  ...(await original<typeof import("./due")>()),
  sendDueWork: async (target: { ref: string }) => calls.push(`send ${target.ref}`),
}));

beforeEach(() => void (calls.length = 0));
afterEach(() => vi.unstubAllEnvs());

/** Runs the body of a function the way the runner does, with every step done at once. */
const run = (fn: unknown, data: Record<string, unknown>) =>
  (fn as { fn: (context: unknown) => Promise<unknown> }).fn({
    event: { data },
    step: { run: (_id: string, work: () => unknown) => work() },
  });

describe("what the job runner is told about the work", () => {
  it("three functions, each with its trigger, its limit and its retries", () => {
    expect(functions.map((fn) => fn.opts)).toEqual([
      expect.objectContaining({
        id: "analyse-transcript",
        triggers: [{ event: "transcript/analysis.due" }],
        concurrency: 5,
        retries: 2,
        checkpointing: false,
      }),
      expect.objectContaining({
        id: "check-suggestions",
        triggers: [{ event: "suggestions/check.due" }],
        concurrency: { limit: 1, key: "event.data.scriptVersion" },
        retries: 2,
        checkpointing: false,
      }),
      expect.objectContaining({
        id: "sweep-background-work",
        triggers: [{ cron: "*/2 * * * *" }],
        concurrency: 1,
      }),
    ]);
  });

  it("the route answers GET, POST and PUT, and gives one step five minutes", () => {
    expect(Object.keys(route).sort()).toEqual(["GET", "POST", "PUT", "maxDuration"]);
    expect(route.maxDuration).toBe(300);
  });
});

describe("what happens after the work", () => {
  it("an analysis that was saved sends the suggestion check of its call; any other end sends nothing", async () => {
    outcome = "analysed";
    await run(analyseTranscriptFunction, { callId: "c1" });
    expect(calls).toEqual(["analyse c1", "send c1"]);
    for (outcome of ["failed", "not_claimed"]) {
      calls.length = 0;
      await run(analyseTranscriptFunction, { callId: "c1" });
      expect(calls).toEqual(["analyse c1"]);
    }
  });

  it("a check that was asked for again while it ran is sent again; any other end sends nothing", async () => {
    outcome = "open";
    await run(checkSuggestionsFunction, { checkId: "s1" });
    expect(calls).toEqual(["check s1", "send s1"]);
    for (outcome of ["done", "failed", "not_claimed"]) {
      calls.length = 0;
      await run(checkSuggestionsFunction, { checkId: "s1" });
      expect(calls).toEqual(["check s1"]);
    }
  });
});

describe("the runner's client", () => {
  const modeWith = async (env: Record<string, string>) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    vi.resetModules();
    return (await import("./client")).inngest.mode;
  };

  it("ignores INNGEST_DEV in production, where it would switch the signature check off", async () => {
    expect(await modeWith({ NODE_ENV: "production", INNGEST_DEV: "1" })).toBe("cloud");
  });

  it("uses it on a developer's machine", async () => {
    expect(await modeWith({ NODE_ENV: "development", INNGEST_DEV: "1" })).toBe("dev");
  });

  it("refuses an unsigned request in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("INNGEST_DEV", "1");
    vi.stubEnv("INNGEST_SIGNING_KEY", "signkey-test-00000000000000000000000000000000");
    vi.resetModules();
    const { POST } = await import("@/app/api/inngest/route");
    const { NextRequest } = await import("next/server");
    const response = await POST(
      new NextRequest(
        "http://localhost/api/inngest?fnId=capzy-partner-finder-analyse-transcript&stepId=step",
        { method: "POST", body: JSON.stringify({ event: { data: { callId: "c1" } }, steps: {} }) },
      ),
      {} as never,
    );
    expect(response.status).toBe(401);
    expect(calls).toEqual([]);
  });
});
