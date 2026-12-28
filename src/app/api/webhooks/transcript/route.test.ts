import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "../../../../../tests/setup/fake-db";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signWebhook } from "@/lib/learning/webhook";
import { POST } from "./route";

/**
 * The address a recording tool delivers to, with the database and the job runner replaced by made-up ones.
 */
let database: FakeDb;
let sent: unknown[];
let runner: () => Promise<void>;
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  db: () => database.client,
}));
vi.mock("@/lib/background/client", () => ({
  inngest: { send: async (events: unknown[]) => (sent.push(...events), runner()) },
}));

const SECRET = "test-only-secret";
const CALL_ID = "0b0f4a52-1111-4222-8333-444455556666";
const body = JSON.stringify({
  event_id: "evt-1",
  call_id: CALL_ID,
  source: "test-tool",
  transcript: [{ speaker: "Accountant", text: "TEST line." }],
});

const deliver = async (rawBody: string, headers: Record<string, string>) => {
  const response = await POST(
    new Request("http://localhost/api/webhooks/transcript", {
      method: "POST",
      body: rawBody,
      headers,
    }),
  );
  return { status: response.status, body: await response.json() };
};
const signed = (rawBody: string, secret = SECRET) => {
  const { timestamp, signature } = signWebhook(rawBody, secret);
  return { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: signature };
};
const functionsCalled = () => database.rpcCalls.map((c) => c.name);

beforeEach(() => {
  sent = [];
  runner = async () => undefined;
  vi.stubEnv("WEBHOOK_SECRET", SECRET);
  database = fakeDb(
    {},
    {
      receive_transcript: () => ({ status: "stored" }),
      due_work: () => [
        { kind: "analyse", ref: CALL_ID, script_version: 1, event_id: "analyse:made-up" },
      ],
    },
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the address a recording tool delivers a transcript to", () => {
  it("stores a rightly signed delivery and tells the worker about that one call; it analyses nothing itself", async () => {
    expect(await deliver(body, signed(body))).toEqual({
      status: 200,
      body: { ok: true, status: "stored" },
    });
    expect(functionsCalled()).toEqual(["receive_transcript", "due_work"]);
    expect(database.rpcCalls[1].args).toMatchObject({ p_ref: CALL_ID });
    expect(sent).toEqual([
      { id: "analyse:made-up", name: "transcript/analysis.due", data: { callId: CALL_ID } },
    ]);
  });

  it("gives the same answer when the job runner is down: the transcript is stored, and that is what counts", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    runner = async () => {
      throw new Error("TEST runner is down");
    };
    expect(await deliver(body, signed(body))).toEqual({
      status: 200,
      body: { ok: true, status: "stored" },
    });
  });

  it("stores nothing and starts no analysis without the signature, or with one made with another secret", async () => {
    expect(await deliver(body, {})).toEqual({
      status: 401,
      body: { ok: false, status: "missing_signature" },
    });
    expect(await deliver(body, signed(body, "another-secret"))).toEqual({
      status: 401,
      body: { ok: false, status: "bad_signature" },
    });
    expect(await deliver(`${body} `, signed(body))).toEqual({
      status: 401,
      body: { ok: false, status: "bad_signature" },
    });
    expect(database.rpcCalls).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("starts no analysis for a duplicate or a refused delivery", async () => {
    database = fakeDb(
      {},
      { receive_transcript: () => ({ status: "duplicate", first_outcome: "stored" }) },
    );
    expect(await deliver(body, signed(body))).toEqual({
      status: 200,
      body: { ok: true, status: "duplicate", reason: null },
    });
    database = fakeDb(
      {},
      { receive_transcript: () => ({ status: "rejected", reason: "unknown_call" }) },
    );
    expect(await deliver(body, signed(body))).toEqual({
      status: 200,
      body: { ok: false, status: "rejected", reason: "unknown_call" },
    });
    expect(sent).toEqual([]);
  });

  it("answers with an error, so the sender tries again, when the transcript could not be stored", async () => {
    database = fakeDb({}, { receive_transcript: () => ({ error: "TEST database is away" }) });
    expect(await deliver(body, signed(body))).toEqual({
      status: 500,
      body: { ok: false, status: "error" },
    });
    expect(sent).toEqual([]);
  });
});
