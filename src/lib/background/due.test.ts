import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "../../../tests/setup/fake-db";
import { BackgroundWorkLine } from "@/components/BackgroundWork";
import { LEARNING_SETTINGS } from "../learning/settings";
import { backgroundWorkAge, notifyDueWork, sendDueWork, waitedText, type DueEvent } from "./due";
import { sweep } from "./sweep";

let database: FakeDb;
vi.mock("../db", async (original) => ({
  ...(await original<typeof import("../db")>()),
  db: () => database.client,
}));
vi.mock("@/lib/auth/server", () => ({ requireActor: async () => ({}) }));

const CALL = "0b0f4a52-1111-4222-8333-444455556666";
const CHECK = "0b0f4a52-1111-4222-8333-777788889999";
const DUE = [
  { kind: "analyse", ref: CALL, script_version: 3, event_id: "analyse:one", waiting_since: "x" },
  { kind: "suggest", ref: CHECK, script_version: 3, event_id: "suggest:one", waiting_since: "x" },
];
const EVENTS: DueEvent[] = [
  { id: "analyse:one", name: "transcript/analysis.due", data: { callId: CALL } },
  { id: "suggest:one", name: "suggestions/check.due", data: { checkId: CHECK, scriptVersion: 3 } },
];
const AGE = { waiting: 2, oldest_seconds: 40, oldest_kind: "analyse", set_aside: 1 };
const down = async () => {
  throw new Error("TEST runner is down");
};

const seed = (due: unknown[] = DUE, age: Record<string, unknown> = AGE) => {
  database = fakeDb(
    {},
    {
      due_work: () => due,
      background_work_age: () => age,
      delete_expired_transcripts: () => 0,
      set_aside_stopped_analyses: () => 0,
    },
  );
};
beforeEach(() => seed());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("sending what is due", () => {
  it("makes one request with ids and a version number only", async () => {
    const send = vi.fn(async () => undefined);
    expect(await sendDueWork({ line: "test-line" }, send)).toBe(2);
    expect(send.mock.calls).toEqual([[EVENTS]]);
  });

  it("asks for one line, or for one call or check whatever its line", async () => {
    await sendDueWork({ line: "test-line" }, async () => undefined);
    await sendDueWork({ ref: CALL }, async () => undefined);
    const p_max_attempts = LEARNING_SETTINGS.analysisMaxAttempts;
    expect(database.rpcCalls.map((c) => c.args)).toEqual([
      { p_line: "test-line", p_max_attempts },
      { p_ref: CALL, p_max_attempts },
    ]);
  });

  it("makes no request when nothing is due, and tells its caller about an error", async () => {
    await expect(sendDueWork({ ref: CALL }, down)).rejects.toThrow("TEST runner is down");
    seed([]);
    expect(await sendDueWork({ ref: CALL }, down)).toBe(0);
  });
});

describe("telling the worker from inside a request", () => {
  beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => undefined));

  it("does not fail the request when the runner is down, and leaves one line in the log", async () => {
    await expect(notifyDueWork(CALL, down)).resolves.toBeUndefined();
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      [`Background work for ${CALL} waits for the next sweep: TEST runner is down`],
    ]);
  });

  it("does not wait for a runner that never answers", async () => {
    vi.useFakeTimers();
    let back = false;
    const told = notifyDueWork(CALL, () => new Promise(() => undefined)).then(() => (back = true));
    await vi.advanceTimersByTimeAsync(LEARNING_SETTINGS.notifyTimeoutMs - 1);
    expect(back).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await told;
    expect(back).toBe(true);
  });

  it("cannot reach a runner from a test: without a key the client refuses to send", async () => {
    const fetched = vi.spyOn(globalThis, "fetch");
    await notifyDueWork(CALL);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe("one sweep", () => {
  const entry = (log: { mock: { calls: unknown[][] } }) => JSON.parse(String(log.mock.calls[0][0]));

  it("tidies up, sends what is due and logs how long the oldest item has waited", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const sent: DueEvent[] = [];
    await sweep({ line: "test-line", send: async (events) => sent.push(...events) });
    expect(sent).toEqual(EVENTS);
    expect(database.rpcCalls.map((c) => c.name)).toEqual([
      "delete_expired_transcripts",
      "set_aside_stopped_analyses",
      "due_work",
      "background_work_age",
    ]);
    expect(entry(info)).toEqual({
      event: "background_work",
      waiting: 2,
      oldestSeconds: 40,
      setAside: 1,
      sent: 2,
    });
  });

  it("logs an error above the limit, also when sending failed, and then fails itself", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    seed(DUE, { ...AGE, oldest_seconds: LEARNING_SETTINGS.backgroundWorkLimitSeconds + 1 });
    await expect(sweep({ line: "test-line", send: down })).rejects.toThrow("TEST runner is down");
    expect(entry(error)).toMatchObject({ oldestSeconds: 301, sent: 0 });
  });
});

describe("the age of the oldest waiting work, as the checks page shows it", () => {
  const shown = async (age: Record<string, unknown> | null) => {
    seed([], age ?? {});
    return renderToStaticMarkup(
      createElement(BackgroundWorkLine, { age: age && (await backgroundWorkAge()) }),
    ).replace(/<[^>]+>/g, "");
  };

  it("is in seconds, then in whole minutes", () => {
    expect([0, 1, 59, 60, 119, 420].map(waitedText)).toEqual([
      "0 seconds",
      "1 second",
      "59 seconds",
      "1 minute",
      "1 minute",
      "7 minutes",
    ]);
  });

  it("says none, the age with its limit, or plainly that it could not be read", async () => {
    const start = "Oldest waiting background work:";
    expect(await shown({ ...AGE, waiting: 0, oldest_seconds: null })).toBe(`${start}none`);
    expect(await shown({ ...AGE, oldest_seconds: 420 })).toBe(
      `${start}7 minutes (limit 5 minutes)`,
    );
    expect(await shown(null)).toBe(`${start}could not be read`);
  });
});
