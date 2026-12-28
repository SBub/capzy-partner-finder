/**
 * K. Never send a name, a phone number, a note or any typed text to product analytics, and never count
 * a business result from analytics.
 *
 * Enforced in application code only: every event goes through cleanProps (src/lib/analytics/events.ts),
 * which keeps a fixed list of properties and drops any text that is not an id or label.
 * This row is not a database matter. The closest honest automated tests are: cleanProps called with
 * hostile values, and a source scan of every place that sends an event. No event is sent here.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, test } from "vitest";
import { cityHash, cleanProps, EVENT_NAMES, isAllowedEvent } from "@/lib/analytics/events";
import { APP_ROOT } from "./helpers";

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? files(path.join(dir, e.name))
      : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
        ? [path.join(dir, e.name)]
        : [],
  );
const SRC = path.join(APP_ROOT, "src");
const sources = files(SRC).map((file) => ({
  file: path.relative(SRC, file),
  text: readFileSync(file, "utf8"),
}));

describe("K. what can be in an event", () => {
  it("names, phone numbers, emails, notes and free text are dropped whatever the property is called", () => {
    const hostile = {
      firm_id: "Audit Test Practice Ltd", // a firm name where an id belongs
      label: "wrong person, ask for Jo",
      result: "call back on 01632 960123",
      source: "jo@made-up.example",
      doubt_id: "They said: we already have a lender",
      fact_key: "https://made-up.example/team?name=Jo Bloggs",
      name: "Jo Bloggs",
      phone: "01632 960123",
      email: "jo@made-up.example",
      notes: "anything",
      actor: "ZZAUDIT Person A",
      main_doubt: "free text",
      quote: "free text",
      $set: { name: "Jo Bloggs" },
      firms: { nested: "Jo Bloggs" },
      passed: Number.NaN,
    };
    expect(cleanProps(hostile)).toEqual({});
  });

  it("ids, fixed labels, numbers and yes/no pass", () => {
    const fine = {
      firm_id: "00000000-0000-4000-8000-000000000000",
      result: "call_back",
      script_version: 1,
      is_simulated: true,
      list_position: null,
      fact_key: "web.sectors",
    };
    expect(cleanProps(fine)).toEqual(fine);
  });

  it("only the listed event names are allowed", () => {
    expect(isAllowedEvent("$pageview")).toBe(false);
    expect(isAllowedEvent("$autocapture")).toBe(false);
    expect(EVENT_NAMES.every((n) => /^[a-z_]+$/.test(n))).toBe(true);
  });

  /**
   * WAS WEAK: city_key was whatever a person typed in the search box (lower-cased), so a name or a
   * phone number typed there by mistake was sent to PostHog.
   * NOW: cleanProps never passes the typed text. It sends cityHash(): a short stable code of the
   * normalised city key. Counts per city still work; the words stay in the tool.
   */
  test("a name and a phone number typed into the city box do not pass: only a code of it is sent", () => {
    const sent = cleanProps({ city_key: "jo bloggs 01632 960123" });
    expect(Object.keys(sent)).toEqual(["city_key"]);
    expect(sent.city_key).toMatch(/^c_[0-9a-f]{14}$/);
    expect(JSON.stringify(sent)).not.toMatch(/jo|bloggs|01632|960123/);
  });

  test("the code is stable per city, whatever the capitals and spaces, and differs between cities", () => {
    const one = cleanProps({ city_key: "made-up town" }).city_key;
    expect(cleanProps({ city_key: "  Made-Up   Town " }).city_key).toBe(one);
    expect(cityHash("made-up town")).toBe(one);
    expect(cleanProps({ city_key: "made-up city" }).city_key).not.toBe(one);
    // A code handed in again stays the same code.
    expect(cleanProps({ city_key: one }).city_key).toBe(one);
    expect(cleanProps({ city_key: "" })).toEqual({});
  });
});

describe("K. where events are sent from", () => {
  it("the analytics libraries are used only inside src/lib/analytics", () => {
    const users = sources
      .filter((s) => /from "posthog-(js|node)"/.test(s.text))
      .map((s) => s.file)
      .sort();
    expect(users).toEqual(["lib/analytics/client.ts", "lib/analytics/server.ts"]);
  });

  it("nobody is identified and nothing on the screen is recorded", () => {
    const all = sources.map((s) => s.text).join("\n");
    expect(all).not.toMatch(/\.identify\(|\.alias\(|\.people\.set|\$set\b/);
    const client = sources.find((s) => s.file === "lib/analytics/client.ts")!.text;
    for (const setting of [
      "autocapture: false",
      "capture_pageview: false",
      "disable_session_recording: true",
      "capture_heatmaps: false",
      "capture_exceptions: false",
      'person_profiles: "identified_only"',
    ]) {
      expect(client).toContain(setting);
    }
  });

  it("both senders pass every event through cleanProps, under a random id", () => {
    const client = sources.find((s) => s.file === "lib/analytics/client.ts")!.text;
    const server = sources.find((s) => s.file === "lib/analytics/server.ts")!.text;
    expect(client.match(/posthog\.capture\(/g)).toHaveLength(1);
    expect(client).toContain("posthog.capture(event, cleanProps(props))");
    expect(server.match(/posthog\.capture\(/g)).toHaveLength(1);
    expect(server).toMatch(/properties: \{ \.\.\.cleanProps\(props\)/);
    expect(server).toContain("const distinctId = await anonymousId()");
  });

  it("every call site sends a listed event, and none passes a name, phone, note or typed text as a value", () => {
    const calls = sources
      .filter((s) => !s.file.startsWith("lib/analytics/"))
      .flatMap((s) =>
        [...s.text.matchAll(/\btrack(?:Server)?\(\s*"([a-z_]+)"\s*,\s*\{([^}]*)\}/g)].map((m) => ({
          file: s.file,
          event: m[1],
          props: m[2],
        })),
      );
    expect(calls.length).toBeGreaterThanOrEqual(8);
    for (const call of calls) {
      expect(isAllowedEvent(call.event), `${call.file}: ${call.event}`).toBe(true);
      // The values handed over are ids, counts and labels. None of these words may appear on the value side.
      // A comparison such as `text !== initial` hands over yes/no, not the text.
      const values = call.props.replace(/\b\w+ [!=]== \w+\b/g, "yes_or_no");
      expect(values, `${call.file}: ${call.event}`).not.toMatch(
        /\b(name|phone|email|notes?|quote|main_doubt|mainDoubt|actor|address|postcode|text|transcript)\b/i,
      );
    }
  });

  it("the browser cannot send its own event names through the tracking components", () => {
    // Components call track() with a literal event name; none builds a name from data.
    const dynamic = sources
      .filter((s) => !s.file.startsWith("lib/analytics/"))
      .flatMap((s) => [...s.text.matchAll(/\btrack(?:Server)?\(\s*[^"\s]/g)].map(() => s.file));
    expect(
      dynamic.filter((f) => !["components/Tracking.tsx", "components/CopyButton.tsx"].includes(f)),
    ).toEqual([]);
  });
});

describe("K. business numbers come from the database", () => {
  it("the results page counts from saved calls and never reads analytics", () => {
    const results = sources.find((s) => s.file === "lib/queries/results.ts")!.text;
    expect(results).toMatch(/from\("sales_call"\)/);
    const readers = sources
      .filter((s) => s.file.startsWith("lib/queries/") || s.file.startsWith("app/"))
      .filter((s) => /posthog|analytics\/server|api\/projects/.test(s.text))
      .map((s) => s.file);
    expect(readers).toEqual([]);
  });

  /**
   * Not verified, cannot be automated here: whether PostHog keeps the sender's IP address is a setting
   * of the PostHog project ("Discard client IP data"), not of this code. The browser library also
   * sends the page address ($current_url, which contains our firm id, not a name) and the browser type
   * with every event; the code removes only $title.
   */
  test.todo(
    "the PostHog project is set to discard IP addresses (a project setting, checked by hand)",
  );
});
