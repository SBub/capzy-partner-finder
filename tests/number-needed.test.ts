import { Suspense } from "react";
import { describe, expect, it } from "vitest";
import { NumberNeededSlot } from "@/app/(app)/number-needed-slot";
import { numberNeededRows } from "@/components/number-needed";
import { practiceStatusText } from "@/components/practice";

describe("Number needed: firms that passed every check but have no phone number", () => {
  it("no firms means no rows, so the section is not shown", () => {
    expect(numberNeededRows([], "Testtown")).toEqual([]);
  });

  it("keeps the order given and makes a plain web search link per firm", () => {
    const rows = numberNeededRows(
      [
        {
          firmId: "f1",
          name: "TEST FIRST ACCOUNTANTS LIMITED",
          estimate: { total: 41 },
          sizeLabel: "small_team",
          reason: "TEST reason",
        },
        {
          firmId: "f2",
          name: "TEST Second & Co",
          estimate: null,
          sizeLabel: "solo",
          reason: "TEST reason",
        },
      ],
      "Testtown",
    );
    expect(rows.map((row) => row.firmId)).toEqual(["f1", "f2"]);
    expect(rows[0]).toMatchObject({
      name: "Test First Accountants Limited",
      clients: 41,
      type: "Small team",
    });
    expect(rows[1]).toMatchObject({ clients: null, type: "Solo" });
    expect(rows[1].searchUrl).toBe(
      "https://www.google.com/search?q=TEST%20Second%20%26%20Co%20Testtown%20phone",
    );
    // The link is a web search a person opens. It can never phone or email anyone.
    for (const row of rows) expect(row.searchUrl.startsWith("https://")).toBe(true);
  });
});

describe("switching city", () => {
  const slot = (cityKey: string) => NumberNeededSlot({ cityKey, cityLabel: "Testtown" });

  // With one boundary for all cities, React kept the old list on screen until this section was ready.
  it("gives 'Number needed' a loading boundary of its own per city, so the rows never wait for it", () => {
    expect(slot("made upton").type).toBe(Suspense);
    expect(slot("made upton").key).toBe("made upton");
    expect(slot("sampleford").key).not.toBe(slot("made upton").key);
    expect(slot("made upton").props.fallback).toBeNull();
  });
});

describe("the status of a practice in words", () => {
  it("gives the status and when it changed, in UK time", () => {
    const state = {
      firmId: "f1",
      name: "TEST Sister",
      status: "no_answer",
      changedAt: "2026-12-28T14:10:00Z",
      reservedBy: null,
      reservedUntil: null,
      size: 2,
      readAtMs: 0,
    };
    expect(practiceStatusText(state)).toBe("No answer, 28 Dec 14:10");
    expect(practiceStatusText({ ...state, status: "new", changedAt: null })).toBe("New");
  });
});
