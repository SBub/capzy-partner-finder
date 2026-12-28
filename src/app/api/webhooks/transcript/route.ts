import { after } from "next/server";
import { processPending } from "@/lib/learning/analyse";
import {
  handleTranscriptWebhook,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from "@/lib/learning/webhook";

/**
 * Where a call recording tool delivers a transcript. This is the only address that is open without the
 * password (see src/proxy.ts): the signature made with WEBHOOK_SECRET is its lock.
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
    if (result.outcome?.status === "stored") {
      const callId = result.outcome.callId;
      // The sender gets its answer now. The analysis starts after the response, best effort;
      // if the platform stops it, the next page load or catch-up step picks the transcript up.
      after(async () => {
        try {
          await processPending({ callId, limit: 1 });
        } catch {
          // the transcript stays "received" and is analysed by the next run
        }
      });
    }
    return Response.json(result.body, { status: result.httpStatus });
  } catch {
    // Not stored: the sender may try again, and the event id makes a second delivery safe.
    return Response.json({ ok: false, status: "error" }, { status: 500 });
  }
}
