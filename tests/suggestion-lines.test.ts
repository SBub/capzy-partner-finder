import { describe, expect, it } from "vitest";
import { countLine, decidedLine, distinctLines, sameLine } from "@/components/suggestion-lines";

describe("proposed lines that repeat each other", () => {
  it("treats lines that differ only in case and punctuation as one", () => {
    expect(sameLine("It's free to join.", "its free to join")).toBe(true);
  });

  it("treats a reworded repeat as one", () => {
    expect(
      sameLine(
        "I understand your clients trust you, so you'll have a named funding assistant on every deal, and there's no obligation to borrow.",
        "Your clients stay in your hands: each deal has a named funding assistant, and nothing commits them to borrow.",
      ),
    ).toBe(true);
  });

  it("keeps two sentences that say different things", () => {
    expect(
      sameLine(
        "It's free to join, and you earn a share of our commission.",
        "We speak to the lenders and do the paperwork.",
      ),
    ).toBe(false);
    expect(sameLine("Yes.", "No.")).toBe(false);
  });

  it("keeps the first of each and drops what the step already says", () => {
    expect(
      distinctLines(
        [
          "We do the paperwork for the client.",
          "we do the paperwork for the client",
          "It costs nothing to join us today.",
        ],
        ["It costs nothing to join us today!"],
      ),
    ).toEqual(["We do the paperwork for the client."]);
  });
});

describe("the count under a suggestion", () => {
  it("drops the word simulated, which every count on this prototype would carry", () => {
    expect(countLine("Raised in 6 of 20 simulated calls")).toBe("Raised in 6 of 20 calls");
    expect(countLine("Raised in 1 of 1 simulated call")).toBe("Raised in 1 of 1 call");
  });

  it("leaves a count of real or mixed calls as it is", () => {
    expect(countLine("Raised in 6 of 20 calls")).toBe("Raised in 6 of 20 calls");
    expect(countLine("Raised in 6 of 20 calls (2 of the 6 were simulated)")).toBe(
      "Raised in 6 of 20 calls (2 of the 6 were simulated)",
    );
  });
});

describe("the line of a decided suggestion", () => {
  const decision = {
    by: "TEST Lead #a1b2c3",
    at: "2030-03-05T12:00:00Z",
    reason: null,
    finalLines: null,
    edited: false,
    resultVersion: 2,
  };

  it("says who approved it, when, and the version that came of it, without the person id", () => {
    expect(decidedLine({ status: "approved", scriptVersion: 1, decision })).toBe(
      "approved by TEST Lead, 5 Mar 2030, now version 2",
    );
  });

  it("says when the wording was changed before approving", () => {
    expect(
      decidedLine({
        status: "approved",
        scriptVersion: 1,
        decision: { ...decision, edited: true },
      }),
    ).toBe("approved with changed wording by TEST Lead, 5 Mar 2030, now version 2");
  });

  it("gives the reason of a rejection", () => {
    expect(
      decidedLine({
        status: "rejected",
        scriptVersion: 1,
        decision: { ...decision, resultVersion: null, reason: "Not our wording" },
      }),
    ).toBe("rejected by TEST Lead, 5 Mar 2030. Reason: Not our wording");
    expect(
      decidedLine({
        status: "rejected",
        scriptVersion: 1,
        decision: { ...decision, by: null, at: null },
      }),
    ).toBe("rejected");
  });

  it("says which version closed a suggestion that was neither approved nor rejected", () => {
    expect(
      decidedLine({
        status: "superseded",
        scriptVersion: 1,
        decision: { ...decision, resultVersion: 3 },
      }),
    ).toBe("closed by version 3");
    expect(decidedLine({ status: "superseded", scriptVersion: 4, decision: null })).toBe(
      "closed by version 5",
    );
  });
});
