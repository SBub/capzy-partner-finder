import { after } from "next/server";
import { PostHog } from "posthog-node";
import { anonymousId } from "@/lib/auth/server";
import { cleanProps, type AnalyticsEvent, type AnalyticsEvents } from "./events";

let client: PostHog | null | undefined;

function posthogClient(): PostHog | null {
  if (client !== undefined) return client;
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) {
    if (process.env.NODE_ENV === "development") {
      console.warn("NEXT_PUBLIC_POSTHOG_KEY is not set: product analytics is switched off.");
    }
    client = null;
    return client;
  }
  client = new PostHog(key, {
    host: process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://eu.i.posthog.com",
    flushAt: 1,
    flushInterval: 0,
  });
  return client;
}

/**
 * The one way the server sends a usage event. Call it from a server action or route handler.
 * It is sent after the response, under the random anonymous id, and can never fail the action.
 */
export async function trackServer<E extends AnalyticsEvent>(
  event: E,
  props: AnalyticsEvents[E],
): Promise<void> {
  try {
    const posthog = posthogClient();
    if (!posthog) return;
    const distinctId = await anonymousId();
    if (!distinctId) return;
    after(async () => {
      try {
        posthog.capture({
          distinctId,
          event,
          properties: { ...cleanProps(props), $process_person_profile: false },
        });
        await posthog.flush();
      } catch {
        // analytics may be lost; business records are in the database
      }
    });
  } catch {
    // never break an action because of analytics
  }
}
