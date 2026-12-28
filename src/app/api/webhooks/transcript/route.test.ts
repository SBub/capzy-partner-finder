import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "../../../../../tests/setup/fake-db";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signWebhook } from "@/lib/learning/webhook";
import { POST } from "./route";

/**
 * The open address of the app, with the database replaced by a made-up one and "after the response"
 * held back so the test can see what was put off until then.
 */
let database: FakeDb;
let afterResponse: (() => Promise<void>)[];
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  db: () => database.client,
}));
vi.mock("next/server", () => ({
  after: (work: () => Promise<void>) => void afterResponse.push(work),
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
  afterResponse = [];
  vi.stubEnv("WEBHOOK_SECRET", SECRET);
  database = fakeDb(
    { call_transcript: [] },
    {
      receive_transcript: () => ({ status: "stored" }),
      delete_expired_transcripts: () => 0,
      claim_transcripts: () => [],
    },
  );
});
afterEach(() => vi.unstubAllEnvs());

describe("the address a recording tool delivers a transcript to", () => {
  it("answers a rightly signed delivery at once, and puts the analysis of that one call off until after the answer", async () => {
    expect(await deliver(body, signed(body))).toEqual({
      status: 200,
      body: { ok: true, status: "stored" },
    });
    expect(functionsCalled()).toEqual(["receive_transcript"]);
    expect(afterResponse).toHaveLength(1);
    await afterResponse[0]();
    expect(database.rpcCalls.find((c) => c.name === "claim_transcripts")!.args).toMatchObject({
      p_call_id: CALL_ID,
      p_limit: 1,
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
    expect(afterResponse).toEqual([]);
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
    expect(afterResponse).toEqual([]);
  });

  it("answers with an error, so the sender tries again, when the transcript could not be stored", async () => {
    database = fakeDb({}, { receive_transcript: () => ({ error: "TEST database is away" }) });
    expect(await deliver(body, signed(body))).toEqual({
      status: 500,
      body: { ok: false, status: "error" },
    });
    expect(afterResponse).toEqual([]);
  });

  it("an analysis that fails after the answer does not undo the stored transcript or throw", async () => {
    database = fakeDb({}, { receive_transcript: () => ({ status: "stored" }) });
    expect((await deliver(body, signed(body))).status).toBe(200);
    await expect(afterResponse[0]()).resolves.toBeUndefined();
  });
});
