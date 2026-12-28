import { describe, expect, it } from "vitest";
import { listPlace, tipPlace } from "@/components/popup-place";

const screen = { width: 1000, height: 800 };
const button = (left: number, top: number, width = 20, height = 20) => ({
  left,
  top,
  width,
  right: left + width,
  bottom: top + height,
});
const tip = { width: 240, height: 100 };

describe("where the tooltip of an info button opens", () => {
  it("opens just below the button, starting a little left of it", () => {
    expect(tipPlace(button(400, 300), tip, screen, "left", false)).toEqual({ top: 326, left: 392 });
  });

  it("ends a little right of the button when it is asked to open to the right side", () => {
    expect(tipPlace(button(400, 300), tip, screen, "right", false)).toEqual({
      top: 326,
      left: 188,
    });
  });

  it("flips above the button when there is no room below", () => {
    expect(tipPlace(button(400, 740), tip, screen, "left", false).top).toBe(634);
  });

  it("opens above when asked to, and flips below when there is no room above", () => {
    expect(tipPlace(button(400, 300), tip, screen, "left", true).top).toBe(194);
    expect(tipPlace(button(400, 40), tip, screen, "left", true).top).toBe(66);
  });

  it("keeps its asked side when it fits on neither, but never starts above the window", () => {
    const short = { width: 1000, height: 150 };
    expect(tipPlace(button(400, 60), tip, short, "left", false).top).toBe(86);
    expect(tipPlace(button(400, 60), tip, short, "left", true).top).toBe(8);
  });

  it("moves sideways to stay inside the window at both edges", () => {
    expect(tipPlace(button(2, 300), tip, screen, "left", false).left).toBe(8);
    expect(tipPlace(button(950, 300), tip, screen, "left", false).left).toBe(752);
    expect(tipPlace(button(30, 300), tip, screen, "right", false).left).toBe(8);
  });
});

describe("where the list of a choose-one field opens", () => {
  it("opens under the field, as wide as the field at least, no taller than 360", () => {
    expect(listPlace(button(100, 200, 160, 36), screen)).toEqual({
      top: 240,
      left: 100,
      minWidth: 160,
      maxHeight: 360,
    });
  });

  it("gets shorter when the window leaves less room below", () => {
    expect(listPlace(button(100, 500, 160, 36), screen)).toMatchObject({
      top: 540,
      maxHeight: 252,
    });
  });

  it("opens upwards near the bottom of the window, when there is more room above", () => {
    const place = listPlace(button(100, 700, 160, 36), screen);
    expect(place.top).toBeUndefined();
    expect(place).toMatchObject({ bottom: 104, maxHeight: 360 });
  });

  it("stays below in a window too small for either side, and is never shorter than 120", () => {
    const place = listPlace(button(100, 40, 160, 36), { width: 1000, height: 200 });
    expect(place).toMatchObject({ top: 80, maxHeight: 120 });
  });

  it("keeps away from the left and right edges of the window", () => {
    expect(listPlace(button(-20, 200, 160, 36), screen).left).toBe(8);
    expect(listPlace(button(900, 200, 160, 36), screen).left).toBe(832);
  });
});
