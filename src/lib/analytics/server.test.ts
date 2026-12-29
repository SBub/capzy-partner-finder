import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cityHash } from "./events";

/**
 * The server side of analytics, with PostHog, the cookie and "after the response" replaced by made-up
 * ones. What is checked is what would leave the tool: nothing without a key or an anonymous id, and
 * otherwise only the cleaned properties under the random id.
 */
const sent: { distinctId: string; event: string; properties: Record<string, unknown> }[] = [];
const started: { key: string; options: Record<string, unknown> }[] = [];
let afterResponse: (() => Promise<void>)[] = [];
let anonymous: string | null = "0b0f4a52-1111-4222-8333-444455556666";
let captureFails = false;

vi.mock("next/server", () => ({
  after: (work: () => Promise<void>) => void afterResponse.push(work),
}));
vi.mock("@/lib/auth/server", () => ({ anonymousId: async () => anonymous }));
vi.mock("posthog-node", () => ({
  PostHog: class {
    constructor(key: string, options: Record<string, unknown>) {
      started.push({ key, options });
    }
    capture(message: (typeof sent)[number]) {
      if (captureFails) throw new Error("TEST analytics is away");
      sent.push(message);
    }
    async flush() {}
  },
}));

async function track(
  props: Record<string, unknown> = { city_key: "Zz Test Place", already_running: false },
) {
  const { trackServer } = await import("./server");
  await trackServer("city_searched", props as { city_key: string; already_running: boolean });
  for (const work of afterResponse.splice(0)) await work();
}

beforeEach(() => {
  vi.resetModules();
  sent.length = 0;
  started.length = 0;
  afterResponse = [];
  anonymous = "0b0f4a52-1111-4222-8333-444455556666";
  captureFails = false;
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "test-only-key");
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("a usage event sent by the server", () => {
  it("goes out after the response, under the random id, with cleaned properties and no person profile", async () => {
    await track({ city_key: "Zz Test Place", already_running: false, typed_by: "TEST Person A" });
    expect(sent).toEqual([
      {
        distinctId: "0b0f4a52-1111-4222-8333-444455556666",
        event: "city_searched",
        properties: {
          city_key: cityHash("zz test place"),
          already_running: false,
          $process_person_profile: false,
        },
      },
    ]);
  });

  it("is not sent before the response is done", async () => {
    const { trackServer } = await import("./server");
    await trackServer("script_copied", {
      firm_id: "0b0f4a52-1111-4222-8333-444455556666",
      script_version: 1,
    });
    expect(sent).toEqual([]);
    expect(afterResponse).toHaveLength(1);
  });

  it("is not sent, and PostHog is not even started, when no key is set", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
    await track();
    expect(started).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("is not sent for a visitor without the anonymous id", async () => {
    anonymous = null;
    await track();
    expect(sent).toEqual([]);
  });

  it("uses the EU address unless another one is set, and starts PostHog once", async () => {
    await track();
    await track();
    expect(started).toEqual([
      {
        key: "test-only-key",
        options: { host: "https://eu.i.posthog.com", flushAt: 1, flushInterval: 0 },
      },
    ]);
    expect(sent).toHaveLength(2);
  });

  it("never fails the action when analytics fails", async () => {
    captureFails = true;
    await expect(track()).resolves.toBeUndefined();
    expect(sent).toEqual([]);
  });
});
