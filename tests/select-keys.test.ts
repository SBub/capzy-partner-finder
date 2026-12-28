import { describe, expect, it } from "vitest";
import { selectKey, type SelectKeyState } from "@/components/select-keys";

const labels = ["All", "Solo", "Small team", "Larger firm"];
const closed = (chosen = -1): SelectKeyState => ({ labels, open: false, active: -1, chosen });
const open = (active: number, chosen = -1): SelectKeyState => ({
  labels,
  open: true,
  active,
  chosen,
});

describe("the keyboard on the choose-one list", () => {
  it("opens on the chosen option with Enter, Space or an arrow, and on the first when nothing is chosen", () => {
    for (const key of ["Enter", " ", "ArrowDown", "ArrowUp"]) {
      expect(selectKey(key, closed(2))).toEqual({ action: { do: "show", at: 2 }, handled: true });
      expect(selectKey(key, closed())).toEqual({ action: { do: "show", at: 0 }, handled: true });
    }
  });

  it("moves one option with the arrows and stops at both ends", () => {
    expect(selectKey("ArrowDown", open(1))?.action).toEqual({ do: "move", to: 2 });
    expect(selectKey("ArrowUp", open(1))?.action).toEqual({ do: "move", to: 0 });
    expect(selectKey("ArrowDown", open(3))?.action).toEqual({ do: "move", to: 3 });
    expect(selectKey("ArrowUp", open(0))?.action).toEqual({ do: "move", to: 0 });
  });

  it("jumps to the first and the last option with Home and End, only while open", () => {
    expect(selectKey("Home", open(2))).toEqual({ action: { do: "move", to: 0 }, handled: true });
    expect(selectKey("End", open(1))).toEqual({ action: { do: "move", to: 3 }, handled: true });
    expect(selectKey("Home", closed(2))).toBeNull();
    expect(selectKey("End", closed(2))).toBeNull();
  });

  it("chooses the highlighted option with Enter or Space", () => {
    expect(selectKey("Enter", open(3, 0))).toEqual({
      action: { do: "choose", index: 3 },
      handled: true,
    });
    expect(selectKey(" ", open(1, 0))).toEqual({
      action: { do: "choose", index: 1 },
      handled: true,
    });
  });

  it("chooses nothing while no option is highlighted", () => {
    expect(selectKey("Enter", open(-1, 2))?.action).toEqual({ do: "show", at: 2 });
  });

  it("closes with Escape, and leaves Escape alone while closed so a dialog around it can use the key", () => {
    expect(selectKey("Escape", open(1))).toEqual({ action: { do: "close" }, handled: true });
    expect(selectKey("Escape", closed(1))).toBeNull();
  });

  it("jumps to the next option that starts with a typed letter, going round, in either case", () => {
    expect(selectKey("s", open(0))?.action).toEqual({ do: "move", to: 1 });
    expect(selectKey("S", open(1))?.action).toEqual({ do: "move", to: 2 });
    expect(selectKey("s", open(2))?.action).toEqual({ do: "move", to: 1 });
    expect(selectKey("l", closed(0))?.action).toEqual({ do: "show", at: 3 });
    expect(selectKey("x", open(0))).toBeNull();
  });

  it("does not take a letter typed with Ctrl, Cmd or Alt, and never blocks the browser for a letter", () => {
    expect(selectKey("s", open(0), true)).toBeNull();
    expect(selectKey("s", open(0))?.handled).toBe(false);
  });

  it("does nothing on a list with no options, or for a key it does not know", () => {
    expect(selectKey("Enter", { labels: [], open: false, active: -1, chosen: -1 })).toBeNull();
    expect(selectKey("Tab", open(1))).toBeNull();
    expect(selectKey("Shift", open(1))).toBeNull();
  });
});
