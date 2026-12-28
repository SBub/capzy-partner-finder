import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EVENT_NAMES,
  WRONG_LABELS,
  cityHash,
  cleanProps,
  isAllowedEvent,
  type AnalyticsEvents,
} from "./events";
import { analyticsKey } from "./events";

describe("the code that stands for a city", () => {
  it("is 'c_' and 14 hex characters, and never holds the words that were typed", () => {
    const code = cityHash("Zz Test Place");
    expect(code).toMatch(/^c_[0-9a-f]{14}$/);
    expect(code).not.toContain("zz");
    expect(code).not.toContain("place");
  });

  it("is the same for the same city however it was typed", () => {
    const code = cityHash("zz test place");
    expect(cityHash("  ZZ   Test\tPlace ")).toBe(code);
    expect(cityHash("Zz Test Place")).toBe(code);
  });

  it("is a fixed value: the browser and the server must agree on it", () => {
    // 7929297801672961 is the published cyrb53 value of "a". A change of the hash would split the counts of one city in two.
    expect(cityHash("a")).toBe(`c_${(7929297801672961).toString(16)}`);
    expect(cityHash("zz test place")).toBe("c_0c6e42fabfe7ed");
  });

  it("differs between two cities, also when they differ by one letter", () => {
    const codes = ["zz test place", "zz test placd", "zz test", "yy test place", ""].map(cityHash);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("is not hashed a second time when it already is a code", () => {
    const code = cityHash("zz test place");
    expect(cityHash(code)).toBe(code);
    expect(cityHash(` ${code.toUpperCase()} `)).toBe(code);
  });
});

describe("the properties that may leave the tool", () => {
  it("always replaces a city by its code, whoever sends the event", () => {
    expect(cleanProps({ city_key: "Zz Test Place" })).toEqual({
      city_key: cityHash("zz test place"),
    });
    expect(cleanProps({ city_key: "TEST Person typed a name here" }).city_key).toMatch(
      /^c_[0-9a-f]{14}$/,
    );
  });

  it("drops an empty city and a very long text in the city box", () => {
    expect(cleanProps({ city_key: "   " })).toEqual({});
    expect(cleanProps({ city_key: "x".repeat(201) })).toEqual({});
  });

  it("keeps numbers, yes or no, and empty values of allowed properties", () => {
    expect(
      cleanProps({
        firms_found: 20,
        list_position: null,
        is_demo: true,
        minutes_after_call: 0,
        edited: false,
      }),
    ).toEqual({
      firms_found: 20,
      list_position: null,
      is_demo: true,
      minutes_after_call: 0,
      edited: false,
    });
  });

  it("drops a number that is not a number", () => {
    expect(
      cleanProps({ firms_found: Number.NaN, passed: Number.POSITIVE_INFINITY, failed: 2 }),
    ).toEqual({ failed: 2 });
  });

  it("keeps a text only when it is an id or a label: no spaces, no long text, no lists or objects", () => {
    expect(
      cleanProps({
        result: "call_back",
        fact_key: "web.sectors",
        firm_id: "0b0f4a52-1111-4222-8333-444455556666",
      }),
    ).toEqual({
      result: "call_back",
      fact_key: "web.sectors",
      firm_id: "0b0f4a52-1111-4222-8333-444455556666",
    });
    expect(
      cleanProps({
        result: "they said no",
        label: "x".repeat(81),
        source: "",
        decision: ["approved"],
        recording: { answer: "agreed" },
        doubt_id: undefined,
      }),
    ).toEqual({});
    expect(cleanProps({ label: "person@example.test" })).toEqual({});
  });

  it("drops every property that is not on the list, whatever its value", () => {
    expect(
      cleanProps({
        name: "x",
        phone: 1,
        note: true,
        quote: null,
        transcript: "y",
        $title: "TEST page title",
      }),
    ).toEqual({});
  });
});

describe("the fixed list of events", () => {
  it("names every event the types allow, each once", () => {
    // Compiles only while each key of AnalyticsEvents is listed here; the run checks the list in the code is the same.
    const every: Record<keyof AnalyticsEvents, true> = {
      city_searched: true,
      list_shown: true,
      firm_opened: true,
      source_link_opened: true,
      script_copied: true,
      first_message_copied: true,
      doubt_opened: true,
      phone_copied: true,
      call_started: true,
      result_saved: true,
      notes_missing_shown: true,
      firm_reported_wrong: true,
      checks_run: true,
      suggestion_decided: true,
      suggestion_opened: true,
      list_simulated: true,
    };
    expect([...EVENT_NAMES].sort()).toEqual(Object.keys(every).sort());
  });

  it("allows only those: nothing PostHog would send by itself", () => {
    for (const name of EVENT_NAMES) expect(isAllowedEvent(name)).toBe(true);
    for (const name of [
      "$pageview",
      "$autocapture",
      "$identify",
      "Firm_opened",
      "firm_opened ",
      "",
    ])
      expect(isAllowedEvent(name), name).toBe(false);
  });

  it("the labels of a 'something is wrong' report all pass as labels", () => {
    for (const label of WRONG_LABELS) expect(cleanProps({ label })).toEqual({ label });
  });
});

describe("where analytics is switched on", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is off on a developer's machine even when a key is set", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "test-only-key");
    expect(analyticsKey()).toBeNull();
  });

  it("is off without a key", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
    expect(analyticsKey()).toBeNull();
  });

  it("is on in production with a key", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "test-only-key");
    expect(analyticsKey()).toBe("test-only-key");
  });
});
