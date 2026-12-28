import { describe, expect, it } from "vitest";
import { fillPlaceholders, piecesToText } from "@/components/fill";

const STEP =
  "\"Hi [name], it's [me] from Capzy. I'm calling because [true reason from the firm's sheet].\"";
const BOTH_SPELLINGS = "Hi [name], it's [me] from Capzy. Ask for [your name].";

describe("filling the gaps in the script", () => {
  it("writes in everything that is known", () => {
    const pieces = fillPlaceholders(STEP, {
      theirName: "Sam",
      myName: "Alex Example",
      reason: "your website names retail",
    });
    expect(piecesToText(pieces)).toBe(
      "\"Hi Sam, it's Alex Example from Capzy. I'm calling because your website names retail.\"",
    );
    expect(pieces.filter((piece) => piece.kind === "gap")).toEqual([]);
    expect(pieces).toHaveLength(1);
  });

  it("keeps a labelled gap for what is not known", () => {
    const pieces = fillPlaceholders(STEP, { theirName: null, myName: "Alex", reason: "  " });
    expect(pieces.filter((piece) => piece.kind === "gap")).toEqual([
      { kind: "gap", label: "their name" },
      { kind: "gap", label: "reason for the call" },
    ]);
    expect(piecesToText(pieces)).toBe(
      "\"Hi [their name], it's Alex from Capzy. I'm calling because [reason for the call].\"",
    );
  });

  it("fills both spellings of the salesperson's name, every time they appear", () => {
    const pieces = fillPlaceholders(BOTH_SPELLINGS, {
      theirName: "Sam",
      myName: "Alex",
      reason: null,
    });
    expect(piecesToText(pieces)).toBe("Hi Sam, it's Alex from Capzy. Ask for Alex.");
  });

  it("leaves other brackets alone", () => {
    const pieces = fillPlaceholders("[your name] [me] [other] text", {
      theirName: null,
      myName: null,
      reason: null,
    });
    expect(piecesToText(pieces)).toBe("[your name] [your name] [other] text");
  });
});
