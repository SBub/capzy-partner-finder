import { createHmac } from "node:crypto";
import { z } from "zod";
import { safeEqual } from "../auth/session";
import { notifyDueWork } from "../background/due";
import { db } from "../db";
import { UUID } from "../queries/format";
import { LEARNING_SETTINGS } from "./settings";

/**
 * The transcript webhook, as one function. The route file (src/app/api/webhooks/transcript/route.ts)
 * only hands it the raw body and two headers, and the simulator calls this same function with a real
 * signature. So a simulated transcript and a future real one take one and the same path.
 *
 * Signature: header `x-webhook-timestamp` = seconds since 1970, header `x-webhook-signature` =
 * "sha256=" + hex HMAC-SHA256 of `${timestamp}.${rawBody}` with WEBHOOK_SECRET. The timestamp is part
 * of what is signed, so an old delivery cannot be replayed with a fresh timestamp.
 * A real recording tool has its own header names and body; connecting one means a small adapter in
 * front of this function, not a change to it.
 */
export const TIMESTAMP_HEADER = "x-webhook-timestamp";
export const SIGNATURE_HEADER = "x-webhook-signature";

export function signWebhook(
  rawBody: string,
  secret: string,
  timestampSeconds: number = Math.floor(Date.now() / 1000),
): { timestamp: string; signature: string } {
  if (!secret) throw new Error("WEBHOOK_SECRET must be set");
  const timestamp = String(timestampSeconds);
  return {
    timestamp,
    signature: `sha256=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex")}`,
  };
}

export type SignatureCheck =
  | { ok: true }
  | {
      ok: false;
      reason: "not_configured" | "missing_signature" | "old_timestamp" | "bad_signature";
    };

export function verifyWebhookSignature(
  rawBody: string,
  timestamp: string | null | undefined,
  signature: string | null | undefined,
  secret: string | undefined,
  now: Date = new Date(),
): SignatureCheck {
  if (!secret) return { ok: false, reason: "not_configured" };
  if (!timestamp || !signature || !/^\d{1,12}$/.test(timestamp))
    return { ok: false, reason: "missing_signature" };
  // Compared in constant time, and before the age check, so a forged request learns nothing from the answer.
  if (!safeEqual(signature, signWebhook(rawBody, secret, Number(timestamp)).signature))
    return { ok: false, reason: "bad_signature" };
  if (
    Math.abs(now.getTime() / 1000 - Number(timestamp)) > LEARNING_SETTINGS.webhookToleranceSeconds
  )
    return { ok: false, reason: "old_timestamp" };
  return { ok: true };
}

const Line = z.object({
  speaker: z.string().trim().min(1).max(80),
  text: z.string().trim().min(1).max(LEARNING_SETTINGS.maxLineChars),
  step: z.string().max(40).optional(),
});
const Body = z.object({
  event_id: z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/),
  call_id: z.string(),
  occurred_at: z.string().optional().nullable(),
  source: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/),
  transcript: z.array(Line).min(1).max(LEARNING_SETTINGS.maxTranscriptLines),
  /** Display information from the simulator only (persona, how the lines were written). Never trusted for a decision. */
  meta: z.record(z.string(), z.union([z.string().max(80), z.boolean(), z.null()])).optional(),
});
export type TranscriptWebhookBody = z.input<typeof Body>;

export type WebhookOutcome =
  | { status: "stored"; callId: string }
  | { status: "duplicate"; firstOutcome: string; reason: string | null }
  | { status: "rejected"; reason: string; callId: string | null };

export type WebhookResponse = {
  httpStatus: number;
  body: { ok: boolean; status: string; reason?: string | null };
  outcome?: WebhookOutcome;
};

/**
 * Checks the signature, then stores the event once and decides what to do with it, in one database step
 * (receive_transcript). Answers:
 *   401  signature missing, wrong, or older than 5 minutes: nothing is stored
 *   400  the body cannot be read and carries no usable event id: nothing is stored
 *   200  stored | duplicate (nothing done; reason same_content when the call's transcript came before
 *        under another event id) | rejected (remembered with its reason; a delivery for an unknown call
 *        is answered and not kept)
 *   409  rejected because the recording question of the call is not answered yet: not remembered,
 *        the same delivery is accepted when it is sent again after "agreed"
 * A rejection is answered with 200 on purpose: the decision is final, and a sender that gets an error
 * would only send the same transcript again.
 *
 * "Stored" also means: the analysis is owed, and the database knows it. The background worker is told
 * about it here, the one place every transcript passes, simulated or not (`notify`; tests pass their own).
 * When it cannot be told, the answer stays the same and the sweeper sends the work.
 */
export async function handleTranscriptWebhook(
  input: {
    rawBody: string;
    timestamp: string | null | undefined;
    signature: string | null | undefined;
    now?: Date;
  },
  notify: (callId: string) => Promise<void> = notifyDueWork,
): Promise<WebhookResponse> {
  if (Buffer.byteLength(input.rawBody, "utf8") > LEARNING_SETTINGS.maxWebhookBytes) {
    return { httpStatus: 413, body: { ok: false, status: "too_large" } };
  }
  const check = verifyWebhookSignature(
    input.rawBody,
    input.timestamp,
    input.signature,
    process.env.WEBHOOK_SECRET,
    input.now,
  );
  if (!check.ok) {
    return {
      httpStatus: check.reason === "not_configured" ? 503 : 401,
      body: { ok: false, status: check.reason },
    };
  }

  let json: unknown;
  try {
    json = JSON.parse(input.rawBody);
  } catch {
    return { httpStatus: 400, body: { ok: false, status: "invalid_json" } };
  }
  const parsed = Body.safeParse(json);
  const loose = (typeof json === "object" && json !== null ? json : {}) as Record<string, unknown>;
  if (!parsed.success) {
    // A signed event with an id but an unusable body is remembered, so it is rejected once and for all.
    const eventId =
      typeof loose.event_id === "string" && /^[A-Za-z0-9_.:-]{1,120}$/.test(loose.event_id)
        ? loose.event_id
        : null;
    if (!eventId) return { httpStatus: 400, body: { ok: false, status: "invalid_body" } };
    const callId =
      typeof loose.call_id === "string" && UUID.test(loose.call_id) ? loose.call_id : null;
    return answer(await receive(eventId, callId, "unknown", null, null, {}), callId);
  }

  const body = parsed.data;
  const callId = UUID.test(body.call_id) ? body.call_id : null;
  const occurredAt =
    body.occurred_at && !Number.isNaN(new Date(body.occurred_at).getTime())
      ? new Date(body.occurred_at).toISOString()
      : null;
  const response = answer(
    await receive(body.event_id, callId, body.source, occurredAt, body.transcript, body.meta ?? {}),
    callId,
  );
  if (response.outcome?.status === "stored") await notify(response.outcome.callId);
  return response;
}

type Received = {
  status: "stored" | "duplicate" | "rejected";
  /** False when the delivery was turned away without keeping its id: sending it again later can succeed. */
  remembered?: boolean;
  first_outcome?: string;
  reason?: string | null;
};

async function receive(
  eventId: string,
  callId: string | null,
  source: string,
  occurredAt: string | null,
  lines: unknown,
  meta: unknown,
): Promise<Received> {
  const { data, error } = await db().rpc("receive_transcript", {
    p_event_id: eventId,
    p_call_id: callId,
    p_source: source,
    p_occurred_at: occurredAt,
    p_lines: lines,
    p_meta: meta,
  });
  if (error) throw new Error(error.message);
  return data as Received;
}

function answer(result: Received, callId: string | null): WebhookResponse {
  if (result.status === "stored") {
    return {
      httpStatus: 200,
      body: { ok: true, status: "stored" },
      outcome: { status: "stored", callId: callId! },
    };
  }
  if (result.status === "duplicate") {
    return {
      httpStatus: 200,
      body: { ok: true, status: "duplicate", reason: result.reason ?? null },
      outcome: {
        status: "duplicate",
        firstOutcome: result.first_outcome ?? "stored",
        reason: result.reason ?? null,
      },
    };
  }
  return {
    // "The recording question is not answered yet" is not final: 409 asks the sender to try again.
    httpStatus: result.reason === "recording_not_answered" ? 409 : 200,
    body: { ok: false, status: "rejected", reason: result.reason ?? null },
    outcome: { status: "rejected", reason: result.reason ?? "rejected", callId },
  };
}
