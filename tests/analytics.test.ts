import { describe, expect, it } from "vitest";
import { cleanProps, isAllowedEvent } from "@/lib/analytics/events";

describe("analytics sends only ids, labels and numbers", () => {
  it("drops unknown properties and anything that looks like free text", () => {
    const cleaned = cleanProps({
      firm_id: "0b0f4a52-1111-4222-8333-444455556666",
      list_position: 3,
      is_demo: false,
      firm_name: "TEST Made-up Accountants",
      actor: "TEST Person",
      label: "a sentence someone typed, with spaces",
      result: "joined",
    });
    expect(cleaned).toEqual({
      firm_id: "0b0f4a52-1111-4222-8333-444455556666",
      list_position: 3,
      is_demo: false,
      result: "joined",
    });
  });

  it("knows only the fixed list of events", () => {
    expect(isAllowedEvent("firm_opened")).toBe(true);
    expect(isAllowedEvent("$pageview")).toBe(false);
    expect(isAllowedEvent("$autocapture")).toBe(false);
  });
});
