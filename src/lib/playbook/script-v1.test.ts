import { describe, expect, it } from "vitest";
import { SECTORS } from "../facts";
import {
  FINANCE_RULE_TEXT,
  LIST_RULES_V1,
  LIST_RULES_V2,
  LIST_RULES_V3,
  PHONE_RULE_TEXT,
  SCRIPT_V1,
} from "./script-v1";

describe("the starting script", () => {
  it("prints each step as its spoken lines in quotes, followed by the instruction when there is one", () => {
    for (const step of [...SCRIPT_V1.steps, SCRIPT_V1.gatekeeper]) {
      const expected = [
        ...step.say.map((line) => `"${line}"`),
        ...(step.instruction ? [step.instruction] : []),
      ].join(" ");
      expect(step.text, step.id).toBe(expected);
      expect(step.say.length, step.id).toBeGreaterThan(0);
    }
  });

  it("names every step and every doubt once", () => {
    const steps = [SCRIPT_V1.gatekeeper.id, ...SCRIPT_V1.steps.map((s) => s.id)];
    expect(new Set(steps).size).toBe(steps.length);
    const doubts = SCRIPT_V1.doubts.map((d) => d.id);
    expect(new Set(doubts).size).toBe(doubts.length);
  });

  it("has no double quote inside a spoken line: the screen finds the words by their quotes", () => {
    for (const step of [...SCRIPT_V1.steps, SCRIPT_V1.gatekeeper])
      for (const line of [
        ...step.say,
        ...(step.id === "gatekeeper" ? SCRIPT_V1.gatekeeper.sayWithoutName : []),
      ])
        expect(line, step.id).not.toContain('"');
  });

  it("leaves only the gaps the screen knows how to fill", () => {
    const gaps = SCRIPT_V1.steps
      .flatMap((s) => s.say)
      .flatMap((line) => line.match(/\[[^\]]*\]/g) ?? []);
    expect([...new Set(gaps)].sort()).toEqual([
      "[me]",
      "[name]",
      "[true reason from the firm's sheet]",
    ]);
  });

  it("has the steps a call cannot do without, the two endings last", () => {
    const ids = SCRIPT_V1.steps.map((s) => s.id);
    for (const id of ["who_and_why", "question", "offer"]) expect(ids).toContain(id);
    expect(ids.slice(-2)).toEqual(["next_step", "not_interested"]);
    expect(SCRIPT_V1.steps.at(-1)!.when).toBeTruthy();
  });

  it("gives every doubt an answer, and a source unless only the company can answer or the answer is our own advice", () => {
    for (const doubt of SCRIPT_V1.doubts) {
      expect(doubt.answer.length, doubt.id).toBeGreaterThan(10);
      if (doubt.sourceUrl) expect(doubt.sourceUrl, doubt.id).toMatch(/^https:\/\//);
    }
    expect(SCRIPT_V1.doubts.filter((d) => !d.sourceUrl).map((d) => d.id)).toEqual([
      "new_company",
      "percentage",
    ]);
    expect(SCRIPT_V1.doubts.filter((d) => d.needsCapzy).map((d) => d.id)).toEqual([
      "fca",
      "percentage",
    ]);
  });
});

describe("the list rules, version by version", () => {
  it("version 1: ten and ten make the list of twenty, and every sector weighs the same", () => {
    expect(LIST_RULES_V1.soloCount + LIST_RULES_V1.teamCount).toBe(LIST_RULES_V1.groupSize);
    expect(Object.keys(LIST_RULES_V1.sectorWeights).sort()).toEqual([...SECTORS].sort());
    expect(new Set(Object.values(LIST_RULES_V1.sectorWeights))).toEqual(new Set([1]));
    expect(LIST_RULES_V1.minClientEstimate).toBeNull();
  });

  it("version 2 is version 1 plus the phone rule, and nothing else", () => {
    const { needsPhone, notes, ...rest } = LIST_RULES_V2;
    expect(rest).toEqual(LIST_RULES_V1);
    expect(needsPhone).toBe(true);
    expect(notes).toEqual([PHONE_RULE_TEXT]);
  });

  it("version 3 is version 2 with the finance rule narrowed, and prints both rules", () => {
    const { financeOfferLeavesOut, notes, ...rest } = LIST_RULES_V3;
    expect({ ...rest, notes: LIST_RULES_V2.notes }).toEqual(LIST_RULES_V2);
    expect(financeOfferLeavesOut).toBe(false);
    expect(notes).toEqual([PHONE_RULE_TEXT, FINANCE_RULE_TEXT]);
  });

  it("an earlier version is not changed by a later one", () => {
    expect("needsPhone" in LIST_RULES_V1).toBe(false);
    expect("financeOfferLeavesOut" in LIST_RULES_V2).toBe(false);
  });
});
