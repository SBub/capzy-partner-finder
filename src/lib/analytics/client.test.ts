import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cityHash } from "./events";

/**
 * The browser side of analytics, with PostHog and the page replaced by made-up ones.
 * What is checked is what would leave the browser, and that everything that watches the screen is off.
 */
type Options = Record<string, unknown> & {
  before_send: (event: { event: string; properties?: Record<string, unknown> } | null) => unknown;
};
const sent: { event: string; props: Record<string, unknown> }[] = [];
let started: { key: string; options: Options }[] = [];
let initFails = false;

vi.mock("posthog-js", () => ({
  default: {
    init: (key: string, options: Options) => {
      if (initFails) throw new Error("TEST analytics cannot start");
      started.push({ key, options });
    },
    capture: (event: string, props: Record<string, unknown>) => void sent.push({ event, props }),
  },
}));

const ANON = "0b0f4a52-1111-4222-8333-444455556666";
const page = (cookie: string) => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("document", { cookie });
};
const load = () => import("./client");

beforeEach(() => {
  vi.resetModules();
  sent.length = 0;
  started = [];
  initFails = false;
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "test-only-key");
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", "");
  page(`other=1; pf_aid=${ANON}; more=2`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a usage event sent by the browser", () => {
  it("carries only cleaned properties", async () => {
    const { track } = await load();
    track("list_shown", {
      city_key: "Zz Test Place",
      firms_found: 20,
      group_seq: 1,
      is_demo: false,
      firm_name: "TEST Made-up Accountants",
    } as never);
    expect(sent).toEqual([
      {
        event: "list_shown",
        props: {
          city_key: cityHash("zz test place"),
          firms_found: 20,
          group_seq: 1,
          is_demo: false,
        },
      },
    ]);
  });

  it("starts PostHog once, under the anonymous id of the cookie", async () => {
    const { track, initAnalytics } = await load();
    track("script_copied", { firm_id: ANON, script_version: 1 });
    track("script_copied", { firm_id: ANON, script_version: 1 });
    expect(initAnalytics()).toBe(true);
    expect(started).toHaveLength(1);
    expect(started[0].key).toBe("test-only-key");
    expect(started[0].options.bootstrap).toEqual({ distinctID: ANON });
    expect(started[0].options.api_host).toBe("https://eu.i.posthog.com");
    expect(sent).toHaveLength(2);
  });

  it("has everything that watches the screen switched off, and makes no person profile", async () => {
    const { initAnalytics } = await load();
    initAnalytics();
    expect(started[0].options).toMatchObject({
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      disable_session_recording: true,
      disable_surveys: true,
      capture_dead_clicks: false,
      capture_heatmaps: false,
      capture_exceptions: false,
      capture_performance: false,
      rageclick: false,
      person_profiles: "identified_only",
      persistence: "memory",
    });
  });

  it("lets through only the fixed events, and takes the page title off them", async () => {
    const { initAnalytics } = await load();
    initAnalytics();
    const { before_send } = started[0].options;
    expect(before_send({ event: "$pageview", properties: {} })).toBeNull();
    expect(before_send({ event: "$autocapture" })).toBeNull();
    expect(before_send(null)).toBeNull();
    expect(
      before_send({
        event: "firm_opened",
        properties: { firm_id: ANON, $title: "TEST Made-up Accountants" },
      }),
    ).toEqual({ event: "firm_opened", properties: { firm_id: ANON } });
  });

  it("is not sent when no key is set, and never tries again", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
    const { track, initAnalytics } = await load();
    track("script_copied", { firm_id: ANON, script_version: 1 });
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "test-only-key");
    expect(initAnalytics()).toBe(false);
    expect(started).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("is not sent before sign-in, and starts with the next event once the cookie is there", async () => {
    page("other=1");
    const { track } = await load();
    track("script_copied", { firm_id: ANON, script_version: 1 });
    expect(started).toEqual([]);
    expect(sent).toEqual([]);
    page(`pf_aid=${ANON}`);
    track("script_copied", { firm_id: ANON, script_version: 1 });
    expect(sent).toHaveLength(1);
  });

  it("does not take a cookie value that is not an id for the anonymous id", async () => {
    page("pf_aid=TEST-Person-A; not_pf_aid=" + ANON);
    const { initAnalytics } = await load();
    expect(initAnalytics()).toBe(false);
  });

  it("does nothing on the server, and never throws when PostHog cannot start", async () => {
    vi.unstubAllGlobals();
    const server = await load();
    expect(server.initAnalytics()).toBe(false);

    vi.resetModules();
    page(`pf_aid=${ANON}`);
    initFails = true;
    const { track, initAnalytics } = await load();
    expect(() => track("script_copied", { firm_id: ANON, script_version: 1 })).not.toThrow();
    initFails = false;
    expect(initAnalytics()).toBe(false);
    expect(sent).toEqual([]);
  });
});
