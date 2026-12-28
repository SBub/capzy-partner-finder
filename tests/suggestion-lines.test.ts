import { describe, expect, it } from "vitest";
import {
  approvedMessage,
  countLine,
  decidedLine,
  distinctLines,
  promotedMessage,
  rejectedMessage,
  sameLine,
  withdrawnMessage,
} from "@/components/suggestion-lines";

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

describe("the count under a suggestion carried to a newer version", () => {
  it("says on which version the calls were made, and only then", () => {
    expect(countLine("Raised in 6 of 20 simulated calls", 1, 2)).toBe(
      "Raised in 6 of 20 calls on version 1",
    );
    expect(countLine("Raised in 6 of 20 simulated calls", 2, 2)).toBe("Raised in 6 of 20 calls");
  });
});

describe("what the page says after an action", () => {
  const added = [
    { stepTitle: "Trust", lines: ["TEST one.", "TEST two."] },
    { stepTitle: "Offer", lines: ["TEST three."] },
  ];

  it("approved: it waits, and nothing in use changed", () => {
    expect(
      approvedMessage("TEST doubt?", { approved: true, approvedBy: "TEST Lead #a1b2c3" }),
    ).toBe('Approved: "TEST doubt?". It waits to be promoted. The script in use did not change.');
  });

  it("approved by someone else first: names them, without the person id", () => {
    expect(
      approvedMessage("TEST doubt?", { approved: false, approvedBy: "TEST Lead #a1b2c3" }),
    ).toBe("TEST Lead approved this a moment ago, with the wording shown below.");
  });

  it("withdrawn and rejected: where the suggestion is now", () => {
    expect(withdrawnMessage("TEST doubt?")).toBe(
      'Approval withdrawn: "TEST doubt?" is back under "To decide".',
    );
    expect(rejectedMessage("TEST doubt?")).toBe(
      'Rejected: "TEST doubt?". The script did not change.',
    );
  });

  it("promoted: the version in use, and every added sentence with its step", () => {
    const result = { version: 2, created: true, promotedBy: "TEST Lead #a1b2c3", added };
    const lines = [
      "Version 2 is in use from the next call. Added:",
      'Trust: "TEST one."',
      'Trust: "TEST two."',
      'Offer: "TEST three."',
    ];
    expect(promotedMessage(result).split("\n")).toEqual(lines);
    expect(promotedMessage({ ...result, created: false }).split("\n")).toEqual([
      `TEST Lead promoted these a moment ago. ${lines[0]}`,
      ...lines.slice(1),
    ]);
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
    expect(decidedLine({ status: "promoted", scriptVersion: 1, decision })).toBe(
      "approved by TEST Lead, 5 Mar 2030, promoted in version 2",
    );
  });

  it("names no version while the approval waits", () => {
    expect(
      decidedLine({
        status: "approved",
        scriptVersion: 1,
        decision: { ...decision, resultVersion: null },
      }),
    ).toBe("approved by TEST Lead, 5 Mar 2030");
  });

  it("says when the wording was changed before approving", () => {
    expect(
      decidedLine({
        status: "promoted",
        scriptVersion: 1,
        decision: { ...decision, edited: true },
      }),
    ).toBe("approved with changed wording by TEST Lead, 5 Mar 2030, promoted in version 2");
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
    const answered =
      "Version 2 already answers this doubt. It is suggested again if it keeps coming up.";
    expect(
      decidedLine({
        status: "superseded",
        scriptVersion: 1,
        decision: { ...decision, by: null, resultVersion: null, reason: answered },
      }),
    ).toBe(`closed. ${answered}`);
    expect(decidedLine({ status: "superseded", scriptVersion: 4, decision: null })).toBe(
      "closed by version 5",
    );
  });
});
