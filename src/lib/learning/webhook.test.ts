import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "../../../tests/setup/fake-db";
import { LEARNING_SETTINGS } from "./settings";
import { handleTranscriptWebhook, signWebhook, verifyWebhookSignature } from "./webhook";

let database: FakeDb;
vi.mock("../db", async (original) => ({
  ...(await original<typeof import("../db")>()),
  db: () => database.client,
}));

const SECRET = "test-only-secret";
const NOW = new Date("2026-03-04T10:00:00Z");
const nowSeconds = Math.floor(NOW.getTime() / 1000);
const CALL_ID = "0b0f4a52-1111-4222-8333-444455556666";

describe("the signature of a transcript delivery", () => {
  const body = '{"event_id":"evt-1"}';
  const good = signWebhook(body, SECRET, nowSeconds);

  it("accepts a delivery signed with the secret a moment ago", () => {
    expect(verifyWebhookSignature(body, good.timestamp, good.signature, SECRET, NOW)).toEqual({
      ok: true,
    });
  });

  it("signs the same body and time the same way, and writes the signature as sha256 and 64 hex characters", () => {
    expect(signWebhook(body, SECRET, nowSeconds)).toEqual(good);
    expect(good.signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(good.timestamp).toBe(String(nowSeconds));
  });

  it("refuses a body that was changed after signing", () => {
    expect(verifyWebhookSignature(`${body} `, good.timestamp, good.signature, SECRET, NOW)).toEqual(
      { ok: false, reason: "bad_signature" },
    );
  });

  it("refuses a signature made with another secret", () => {
    const other = signWebhook(body, "another-secret", nowSeconds);
    expect(verifyWebhookSignature(body, other.timestamp, other.signature, SECRET, NOW)).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("refuses an old delivery sent again with a fresh timestamp: the time is part of what is signed", () => {
    const old = signWebhook(body, SECRET, nowSeconds - 3600);
    expect(verifyWebhookSignature(body, String(nowSeconds), old.signature, SECRET, NOW)).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("refuses a rightly signed delivery that is older, or further ahead, than the tolerance", () => {
    const edge = LEARNING_SETTINGS.webhookToleranceSeconds;
    for (const [offset, expected] of [
      [-edge, true],
      [edge, true],
      [-edge - 1, false],
      [edge + 1, false],
    ] as const) {
      const signed = signWebhook(body, SECRET, nowSeconds + offset);
      expect(
        verifyWebhookSignature(body, signed.timestamp, signed.signature, SECRET, NOW).ok,
        String(offset),
      ).toBe(expected);
    }
    const late = signWebhook(body, SECRET, nowSeconds - edge - 1);
    expect(verifyWebhookSignature(body, late.timestamp, late.signature, SECRET, NOW)).toEqual({
      ok: false,
      reason: "old_timestamp",
    });
  });

  it("refuses a delivery with a header missing or a timestamp that is not a number", () => {
    expect(verifyWebhookSignature(body, null, good.signature, SECRET, NOW)).toEqual({
      ok: false,
      reason: "missing_signature",
    });
    expect(verifyWebhookSignature(body, good.timestamp, undefined, SECRET, NOW)).toEqual({
      ok: false,
      reason: "missing_signature",
    });
    expect(verifyWebhookSignature(body, "yesterday", good.signature, SECRET, NOW)).toEqual({
      ok: false,
      reason: "missing_signature",
    });
  });

  it("accepts nothing when no secret is set, and cannot sign without one", () => {
    expect(verifyWebhookSignature(body, good.timestamp, good.signature, undefined, NOW)).toEqual({
      ok: false,
      reason: "not_configured",
    });
    expect(verifyWebhookSignature(body, good.timestamp, good.signature, "", NOW)).toEqual({
      ok: false,
      reason: "not_configured",
    });
    expect(() => signWebhook(body, "")).toThrow("WEBHOOK_SECRET must be set");
  });
});

describe("a transcript delivery, from the raw body to the answer", () => {
  let received: Record<string, unknown>[];
  let answer: unknown;
  let notified: string[];
  const notify = async (callId: string) => void notified.push(callId);

  const deliver = (body: unknown, signedWith = SECRET) => {
    const rawBody = typeof body === "string" ? body : JSON.stringify(body);
    const { timestamp, signature } = signWebhook(rawBody, signedWith, nowSeconds);
    return handleTranscriptWebhook({ rawBody, timestamp, signature, now: NOW }, notify);
  };
  const valid = (over: Record<string, unknown> = {}) => ({
    event_id: "evt-1",
    call_id: CALL_ID,
    source: "test-tool",
    occurred_at: "2026-03-04T09:30:00+01:00",
    transcript: [{ speaker: " Accountant ", text: " TEST line. " }],
    ...over,
  });

  beforeEach(() => {
    received = [];
    notified = [];
    answer = { status: "stored" };
    database = fakeDb({}, { receive_transcript: (args) => (received.push(args), answer) });
    vi.stubEnv("WEBHOOK_SECRET", SECRET);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("stores a good delivery, with the lines tidied and the time written one way", async () => {
    const response = await deliver(valid({ meta: { persona: "TEST persona", simulated: true } }));
    expect(response).toEqual({
      httpStatus: 200,
      body: { ok: true, status: "stored" },
      outcome: { status: "stored", callId: CALL_ID },
    });
    expect(received).toEqual([
      {
        p_event_id: "evt-1",
        p_call_id: CALL_ID,
        p_source: "test-tool",
        p_occurred_at: "2026-03-04T08:30:00.000Z",
        p_lines: [{ speaker: "Accountant", text: "TEST line." }],
        p_meta: { persona: "TEST persona", simulated: true },
      },
    ]);
    expect(notified).toEqual([CALL_ID]);
  });

  it("answers the same content under another event id as a duplicate, and wakes nobody", async () => {
    answer = { status: "duplicate", first_outcome: "stored", reason: "same_content" };
    expect(await deliver(valid({ event_id: "evt-2" }))).toMatchObject({
      httpStatus: 200,
      body: { ok: true, status: "duplicate", reason: "same_content" },
    });
    expect(notified).toEqual([]);
  });

  it("answers a second delivery of the same event as a duplicate, and a refused one with its reason, both with 200", async () => {
    answer = { status: "duplicate", first_outcome: "rejected", reason: "unknown_call" };
    expect(await deliver(valid())).toEqual({
      httpStatus: 200,
      body: { ok: true, status: "duplicate", reason: "unknown_call" },
      outcome: { status: "duplicate", firstOutcome: "rejected", reason: "unknown_call" },
    });
    answer = { status: "rejected", reason: "recording_not_agreed" };
    expect(await deliver(valid())).toEqual({
      httpStatus: 200,
      body: { ok: false, status: "rejected", reason: "recording_not_agreed" },
      outcome: { status: "rejected", reason: "recording_not_agreed", callId: CALL_ID },
    });
  });

  it("asks the sender to try again (409) when the recording question of the call is not answered yet", async () => {
    answer = { status: "rejected", reason: "recording_not_answered", remembered: false };
    expect(await deliver(valid())).toEqual({
      httpStatus: 409,
      body: { ok: false, status: "rejected", reason: "recording_not_answered" },
      outcome: { status: "rejected", reason: "recording_not_answered", callId: CALL_ID },
    });
    answer = { status: "rejected", reason: "unknown_call", remembered: false };
    expect((await deliver(valid())).httpStatus).toBe(200);
  });

  it("hands a call id that is not an id, and a date that is not a date, to the database as missing", async () => {
    await deliver(valid({ call_id: "not-an-id", occurred_at: "last Tuesday" }));
    expect(received[0]).toMatchObject({ p_call_id: null, p_occurred_at: null });
  });

  it("stores nothing when the signature is wrong, missing, or no secret is set", async () => {
    expect(await deliver(valid(), "another-secret")).toEqual({
      httpStatus: 401,
      body: { ok: false, status: "bad_signature" },
    });
    expect(
      await handleTranscriptWebhook({
        rawBody: JSON.stringify(valid()),
        timestamp: null,
        signature: null,
        now: NOW,
      }),
    ).toEqual({ httpStatus: 401, body: { ok: false, status: "missing_signature" } });
    vi.stubEnv("WEBHOOK_SECRET", "");
    expect(await deliver(valid())).toEqual({
      httpStatus: 503,
      body: { ok: false, status: "not_configured" },
    });
    expect(received).toEqual([]);
  });

  it("refuses a body that is too large before anything else", async () => {
    const response = await deliver(
      valid({
        transcript: [
          { speaker: "Accountant", text: "x".repeat(LEARNING_SETTINGS.maxWebhookBytes) },
        ],
      }),
    );
    expect(response).toEqual({ httpStatus: 413, body: { ok: false, status: "too_large" } });
    expect(received).toEqual([]);
  });

  it("stores nothing for a signed body that is not JSON, or has no usable event id", async () => {
    expect(await deliver("not json at all")).toEqual({
      httpStatus: 400,
      body: { ok: false, status: "invalid_json" },
    });
    expect(await deliver({ call_id: CALL_ID })).toEqual({
      httpStatus: 400,
      body: { ok: false, status: "invalid_body" },
    });
    expect(await deliver(valid({ event_id: "has spaces in it" }))).toEqual({
      httpStatus: 400,
      body: { ok: false, status: "invalid_body" },
    });
    expect(await deliver("[1,2]")).toEqual({
      httpStatus: 400,
      body: { ok: false, status: "invalid_body" },
    });
    expect(received).toEqual([]);
  });

  it("remembers a signed event with an id and an unusable body, so it is refused once and for all", async () => {
    answer = { status: "rejected", reason: "invalid_body" };
    const response = await deliver(valid({ transcript: [] }));
    expect(response.httpStatus).toBe(200);
    expect(response.body).toEqual({ ok: false, status: "rejected", reason: "invalid_body" });
    expect(received).toEqual([
      {
        p_event_id: "evt-1",
        p_call_id: CALL_ID,
        p_source: "unknown",
        p_occurred_at: null,
        p_lines: null,
        p_meta: {},
      },
    ]);
  });

  it.each([
    ["an empty line", { transcript: [{ speaker: "Accountant", text: "   " }] }],
    [
      "a line longer than the limit",
      {
        transcript: [
          { speaker: "Accountant", text: "x".repeat(LEARNING_SETTINGS.maxLineChars + 1) },
        ],
      },
    ],
    [
      "more lines than the limit",
      {
        transcript: Array.from({ length: LEARNING_SETTINGS.maxTranscriptLines + 1 }, () => ({
          speaker: "A",
          text: "TEST",
        })),
      },
    ],
    ["a source with spaces", { source: "some tool" }],
    ["extra information that is not a short text", { meta: { persona: { nested: true } } }],
  ])("treats %s as an unusable body: no transcript reaches the database", async (_what, over) => {
    await deliver(valid(over));
    expect(received).toHaveLength(1);
    expect(received[0].p_lines).toBeNull();
  });

  it("fails loudly when the database cannot store the event, so the sender tries again", async () => {
    database = fakeDb({}, { receive_transcript: () => ({ error: "TEST database is away" }) });
    await expect(deliver(valid())).rejects.toThrow("TEST database is away");
  });
});
