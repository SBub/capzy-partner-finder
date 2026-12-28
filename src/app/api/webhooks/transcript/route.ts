import {
  handleTranscriptWebhook,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from "@/lib/learning/webhook";

/**
 * Where a call recording tool delivers a transcript. It is open without the password (see src/proxy.ts):
 * the signature made with WEBHOOK_SECRET is its lock. It only stores; the analysis is background work.
 * Everything it does is in handleTranscriptWebhook; the simulator calls that same function.
 */
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    const result = await handleTranscriptWebhook({
      rawBody,
      timestamp: request.headers.get(TIMESTAMP_HEADER),
      signature: request.headers.get(SIGNATURE_HEADER),
    });
    return Response.json(result.body, { status: result.httpStatus });
  } catch {
    // Not stored: the sender may try again, and the event id makes a second delivery safe.
    return Response.json({ ok: false, status: "error" }, { status: 500 });
  }
}
