import { serve } from "inngest/next";
import { inngest } from "@/lib/background/client";
import { functions } from "@/lib/background/functions";

/**
 * The address the job runner calls to do the background work, one step per request. It is open without
 * the password (see src/proxy.ts): `serve` checks the runner's signature, made with INNGEST_SIGNING_KEY.
 * One step can be a model call that times out and is tried again, which takes over three minutes.
 */
export const maxDuration = 300;

export const { GET, POST, PUT } = serve({ client: inngest, functions });
