import { Inngest } from "inngest";

/**
 * The client of the job runner. Its keys come from INNGEST_EVENT_KEY and INNGEST_SIGNING_KEY; on a
 * developer's machine INNGEST_DEV=1 points it at the local runner instead (yarn worker:dev).
 * In production INNGEST_DEV is ignored: it would switch off the signature check of /api/inngest,
 * an address that is open to the internet.
 */
export const inngest = new Inngest({
  id: "capzy-partner-finder",
  isDev: process.env.NODE_ENV === "production" ? false : undefined,
});
