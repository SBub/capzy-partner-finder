import { describe, expect, it } from "vitest";
import {
  CALL_LABEL,
  RESULT_LABEL,
  SIZE_LABEL,
  STATUS_LABEL,
  UUID,
  formatDay,
  formatDayTime,
  formatDayTimeShort,
  formatTime,
} from "./format";

describe("dates on the screens are UK time, whatever the server's own clock", () => {
  // 14:05 UTC in winter is 14:05 in the UK; in summer the UK is one hour ahead.
  const winter = "2000-01-15T14:05:00Z";
  const summer = "2000-07-15T14:05:00Z";

  it("a day", () => {
    expect(formatDay(winter)).toBe("15 Jan 2000");
    // 23:30 UTC on a summer evening is already the next day in the UK.
    expect(formatDay("2000-07-15T23:30:00Z")).toBe("16 Jul 2000");
  });

  it("a day with the time", () => {
    expect(formatDayTime(winter)).toBe("15 Jan 2000, 14:05");
    expect(formatDayTime(summer)).toBe("15 Jul 2000, 15:05");
  });

  it("the short form leaves the year and the comma out", () => {
    expect(formatDayTimeShort(winter)).toBe("15 Jan 14:05");
    expect(formatDayTimeShort(summer)).toBe("15 Jul 15:05");
  });

  it("a time alone, on the 24 hour clock", () => {
    expect(formatTime(winter)).toBe("14:05");
    expect(formatTime(summer)).toBe("15:05");
    expect(formatTime("2000-01-15T00:07:00Z")).toBe("00:07");
  });

  it("a missing or broken date never shows 'Invalid Date'", () => {
    for (const bad of [null, undefined, "", "not a date"]) {
      expect(formatDay(bad)).toBe("date unknown");
      expect(formatDayTime(bad)).toBe("date unknown");
      expect(formatDayTimeShort(bad)).toBe("date unknown");
      expect(formatTime(bad)).toBe("");
    }
  });
});

describe("labels", () => {
  it("every status the database can hold has words for the screen", () => {
    for (const status of [
      "new",
      "no_answer",
      "call_back",
      "joined",
      "not_interested",
      "do_not_contact",
    ]) {
      expect(STATUS_LABEL[status]).toMatch(/^[A-Z][a-z ]+$/);
      expect(RESULT_LABEL[status]).toBe(STATUS_LABEL[status]);
    }
  });

  it("every size and call label has words for the screen", () => {
    expect(Object.keys(SIZE_LABEL).sort()).toEqual([
      "larger_firm",
      "not_confirmed",
      "small_team",
      "solo",
    ]);
    expect(Object.keys(CALL_LABEL).sort()).toEqual(["do_not_call", "not_checked", "ok_to_call"]);
    expect(SIZE_LABEL.not_confirmed).toBe("Size not confirmed");
  });
});

describe("the id check used before any id reaches the database", () => {
  it("accepts an id in either case", () => {
    expect(UUID.test("0a1b2c3d-0000-4000-8000-00000000abcd")).toBe(true);
    expect(UUID.test("0A1B2C3D-0000-4000-8000-00000000ABCD")).toBe(true);
  });

  it("refuses anything else, also text around a real id", () => {
    const id = "0a1b2c3d-0000-4000-8000-00000000abcd";
    for (const bad of [
      "",
      "1",
      id.slice(1),
      `${id}0`,
      ` ${id}`,
      `${id}\n`,
      `${id}' or '1'='1`,
      id.replace("a", "g"),
      id.replaceAll("-", ""),
    ]) {
      expect(UUID.test(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});
