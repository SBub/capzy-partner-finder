import { describe, expect, it } from "vitest";
import { fillPlaceholders, openGaps, piecesToText } from "@/components/fill";

const STEP =
  "\"Hi [name], it's [me] from Capzy. I'm calling because [true reason from the firm's sheet].\"";
const MESSAGE = "Hi [name],\n\nI'm [your name] from Capzy.\n\n[your name]";

describe("filling the gaps in the script and the follow-up message", () => {
  it("writes in everything that is known", () => {
    const pieces = fillPlaceholders(STEP, {
      theirName: "Sam",
      myName: "Alex Example",
      reason: "your website names retail",
    });
    expect(piecesToText(pieces)).toBe(
      "\"Hi Sam, it's Alex Example from Capzy. I'm calling because your website names retail.\"",
    );
    expect(openGaps(pieces)).toEqual([]);
    expect(pieces).toHaveLength(1);
  });

  it("keeps a labelled gap for what is not known", () => {
    const pieces = fillPlaceholders(STEP, { theirName: null, myName: "Alex", reason: "  " });
    expect(openGaps(pieces)).toEqual(["their name", "reason for the call"]);
    expect(piecesToText(pieces)).toBe(
      "\"Hi [their name], it's Alex from Capzy. I'm calling because [reason for the call].\"",
    );
    expect(pieces.filter((piece) => piece.kind === "gap")).toHaveLength(2);
  });

  it("fills both spellings of the salesperson's name, every time they appear", () => {
    const pieces = fillPlaceholders(MESSAGE, { theirName: "Sam", myName: "Alex", reason: null });
    expect(piecesToText(pieces)).toBe("Hi Sam,\n\nI'm Alex from Capzy.\n\nAlex");
  });

  it("lists an open gap once and leaves other brackets alone", () => {
    const pieces = fillPlaceholders("[your name] [me] [other] text", {
      theirName: null,
      myName: null,
      reason: null,
    });
    expect(openGaps(pieces)).toEqual(["your name"]);
    expect(piecesToText(pieces)).toBe("[your name] [your name] [other] text");
  });
});
