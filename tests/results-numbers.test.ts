import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RateBars, percent, versionColor } from "@/components/charts";
import { doubtTag, minutes, versionTotals } from "@/components/results-numbers";

type Version = Parameters<typeof versionTotals>[0][number];
const version = (
  number: number,
  outcomes: Version["outcomes"],
  analysed = { simulated: 0, real: 0 },
): Version => ({
  version: number,
  approvedBy: "TEST Lead",
  approvedAt: "2030-01-01T00:00:00Z",
  changeSummary: null,
  basedOnSimulatedCalls: false,
  change: null,
  calls: { simulated: 0, real: 0 },
  analysed,
  outcomes,
  doubts: [],
});

describe("the numbers of the Results page", () => {
  it("writes a share as a whole percent, and 0% when there is nothing to share", () => {
    expect(percent(2, 7)).toBe(29);
    expect(percent(1, 3)).toBe(33);
    expect(percent(2, 3)).toBe(67);
    expect(percent(7, 7)).toBe(100);
    expect(percent(0, 7)).toBe(0);
    expect(percent(0, 0)).toBe(0);
    expect(percent(3, 0)).toBe(0);
  });

  it("counts simulated and real calls together, and leaves open calls out of the total", () => {
    const [totals] = versionTotals([
      version(
        1,
        {
          joined: { simulated: 2, real: 1 },
          call_back: { simulated: 0, real: 4 },
          no_answer: { simulated: 3, real: 0 },
          open: { simulated: 5, real: 5 },
        },
        { simulated: 4, real: 2 },
      ),
    ]);
    expect(totals.outcomes).toEqual({
      joined: 3,
      call_back: 4,
      not_interested: 0,
      no_answer: 3,
      do_not_contact: 0,
    });
    expect(totals.total).toBe(10);
    expect(totals.analysed).toBe(6);
  });

  it("gives a version with no saved result a total of 0, so it gets no bar", () => {
    expect(versionTotals([version(2, { open: { simulated: 3, real: 0 } })])[0].total).toBe(0);
    expect(versionTotals([])).toEqual([]);
  });

  it("says whether the script answered a doubt", () => {
    expect(doubtTag(0, 0)).toBeNull();
    expect(doubtTag(4, 0)).toBe("script answers it");
    expect(doubtTag(4, 4)).toBe("not answered");
    expect(doubtTag(4, 1)).toBe("not answered in 1 of 4");
  });

  it("writes call time in whole minutes", () => {
    expect(minutes(60_000)).toBe("1 minute");
    expect(minutes(89_000)).toBe("1 minute");
    expect(minutes(90_000)).toBe("2 minutes");
    expect(minutes(0)).toBe("0 minutes");
    expect(minutes(25 * 60_000)).toBe("25 minutes");
  });

  it("keeps one colour per script version, whichever versions exist", () => {
    expect(versionColor(1)).not.toBe(versionColor(2));
    expect(versionColor(2)).not.toBe(versionColor(3));
    expect(versionColor(4)).toBe(versionColor(1));
    expect(versionColor(0)).toMatch(/^#[0-9a-f]{6}$/);
    expect(versionColor(-1)).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("the bars of the Results page", () => {
  const rows = [
    {
      key: "a",
      label: "Version 1",
      name: "Joined, version 1",
      count: 1,
      total: 4,
      color: "#111111",
    },
    {
      key: "b",
      label: "Version 2",
      name: "Joined, version 2",
      count: 0,
      total: 5,
      color: "#222222",
      tooFew: "too few calls",
    },
  ];
  const html = renderToStaticMarkup(
    createElement(RateBars, {
      caption: "Share of calls that joined",
      unit: "calls with a result",
      rows,
    }),
  );

  it("draws each bar as its share of its own total, and no bar for zero", () => {
    expect(html).toContain("width:25%");
    expect(html.match(/width:\d/g)).toHaveLength(1);
  });

  it("writes the percent and the count beside every bar, and says when there are too few calls", () => {
    expect(html).toContain("25%</span> · 1 of 4");
    expect(html).toContain("0%</span> · 0 of 5 · too few calls");
  });

  it("gives screen readers the same numbers as a table", () => {
    expect(html).toContain("<caption>Share of calls that joined</caption>");
    expect(html).toContain(
      '<th scope="row">Joined, version 1</th><td>25%</td><td>1</td><td>4</td>',
    );
    expect(html).toContain(
      '<th scope="row">Joined, version 2</th><td>0%</td><td>0</td><td>5</td><td>too few calls</td>',
    );
  });
});
