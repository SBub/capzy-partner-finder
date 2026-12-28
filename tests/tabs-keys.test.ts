import { describe, expect, it } from "vitest";
import { activeTabId, tabKeyTarget, tabQuery } from "@/components/tabs-keys";

const tabs = [
  { id: "call" },
  { id: "prep", aliases: ["facts"] },
  { id: "message" },
  { id: "history" },
];

describe("which tab is shown", () => {
  it("shows the first tab when the address names none, or one that does not exist", () => {
    expect(activeTabId(tabs, null)).toBe("call");
    expect(activeTabId(tabs, "")).toBe("call");
    expect(activeTabId(tabs, "nowhere")).toBe("call");
  });

  it("shows the tab the address names, also by an older name", () => {
    expect(activeTabId(tabs, "history")).toBe("history");
    expect(activeTabId(tabs, "facts")).toBe("prep");
  });
});

describe("the keyboard on the tab row", () => {
  it("moves right and left, going round at the ends", () => {
    expect(tabKeyTarget("ArrowRight", 0, 4)).toBe(1);
    expect(tabKeyTarget("ArrowRight", 3, 4)).toBe(0);
    expect(tabKeyTarget("ArrowLeft", 2, 4)).toBe(1);
    expect(tabKeyTarget("ArrowLeft", 0, 4)).toBe(3);
  });

  it("jumps to the first and the last tab, and ignores other keys", () => {
    expect(tabKeyTarget("Home", 2, 4)).toBe(0);
    expect(tabKeyTarget("End", 1, 4)).toBe(3);
    expect(tabKeyTarget("Enter", 1, 4)).toBe(-1);
    expect(tabKeyTarget("a", 1, 4)).toBe(-1);
  });
});

describe("the address of a tab", () => {
  it("names the tab and keeps what else was in the address", () => {
    expect(tabQuery("city=testcity", "prep", "call")).toBe("city=testcity&tab=prep");
    expect(tabQuery("tab=history", "prep", "call")).toBe("tab=prep");
  });

  it("drops the name for the first tab, so its address is the plain one", () => {
    expect(tabQuery("tab=prep", "call", "call")).toBe("");
    expect(tabQuery("city=testcity&tab=prep", "call", "call")).toBe("city=testcity");
  });
});
