import { describe, expect, it } from "vitest";
import { ROW_CONTROLS, rowPressOpens } from "@/components/row-press";

const plain = { onControl: false, selectedText: "", handled: false, button: 0 };

describe("pressing a table row to open its page", () => {
  it("opens on a plain press anywhere in the row", () => {
    expect(rowPressOpens(plain)).toBe(true);
  });

  it("leaves a press on a link, a button or an info pop-up to that control", () => {
    expect(rowPressOpens({ ...plain, onControl: true })).toBe(false);
    for (const control of ["a", "button", "[role='tooltip']", "[popover]"])
      expect(ROW_CONTROLS.split(", "), control).toContain(control);
  });

  it("does not open while text is being selected", () => {
    expect(rowPressOpens({ ...plain, selectedText: "Example Accounting" })).toBe(false);
    expect(rowPressOpens({ ...plain, selectedText: "  " })).toBe(true);
  });

  it("does not open when something in the row already took the press, or for another mouse button", () => {
    expect(rowPressOpens({ ...plain, handled: true })).toBe(false);
    expect(rowPressOpens({ ...plain, button: 1 })).toBe(false);
  });
});
