import { describe, expect, it } from "vitest";
import type { ScriptContent } from "../contracts";
import { SCRIPT_V1 } from "../playbook/script-v1";
import {
  DEFAULT_STEP_FOR_DOUBT,
  DOUBT_TYPES,
  OTHER_DOUBT,
  answeredByScript,
  doubtLabel,
  isDoubtType,
  playbookDoubt,
} from "./doubts";

const script = (steps: unknown[], doubts: ScriptContent["doubts"] = []): ScriptContent =>
  ({ steps, doubts, whenIfSomeoneElseAnswers: "" }) as ScriptContent;

describe("the fixed list of doubts", () => {
  it("is exactly the list of doubts the starting script answers", () => {
    expect([...DOUBT_TYPES]).toEqual(SCRIPT_V1.doubts.map((d) => d.id));
  });

  it("knows its own types and nothing else", () => {
    expect(isDoubtType("cost")).toBe(true);
    expect(isDoubtType(OTHER_DOUBT)).toBe(false);
    expect(isDoubtType("made_up_doubt")).toBe(false);
    expect(isDoubtType(7)).toBe(false);
    expect(isDoubtType(null)).toBe(false);
  });

  it("sends every doubt to a step the starting script has", () => {
    const stepIds = SCRIPT_V1.steps.map((s) => s.id);
    for (const type of DOUBT_TYPES) expect(stepIds, type).toContain(DEFAULT_STEP_FOR_DOUBT[type]);
  });
});

describe("the wording of a doubt", () => {
  it("comes from the starting script when no version is given", () => {
    expect(doubtLabel("cost")).toBe(SCRIPT_V1.doubts.find((d) => d.id === "cost")!.doubt);
  });

  it("comes from the given script version when that version words it", () => {
    const own = script(
      [],
      [{ id: "cost", doubt: "TEST what is the price?", answer: "TEST answer" }],
    );
    expect(doubtLabel("cost", own)).toBe("TEST what is the price?");
    expect(playbookDoubt("cost", own)?.answer).toBe("TEST answer");
    // A doubt this version does not word falls back to the starting script.
    expect(doubtLabel("fca", own)).toBe(SCRIPT_V1.doubts.find((d) => d.id === "fca")!.doubt);
  });

  it("has a plain label for a doubt outside the list, and shows an unknown id as it is", () => {
    expect(doubtLabel(OTHER_DOUBT)).toBe("Another doubt");
    expect(doubtLabel("made_up_doubt")).toBe("made_up_doubt");
    expect(playbookDoubt("made_up_doubt")).toBeUndefined();
  });
});

describe("which doubts a script version answers", () => {
  it("is nothing for the starting script", () => {
    expect(answeredByScript(SCRIPT_V1).size).toBe(0);
  });

  it("is read from the steps that say so, the first step winning", () => {
    const answered = answeredByScript(
      script([
        { id: "trust", title: "T", text: "", answersDoubts: ["client_trust"] },
        { id: "offer", title: "O", text: "", answersDoubts: ["cost", "client_trust", 5] },
        { id: "question", title: "Q", text: "", answersDoubts: "cost" },
      ]),
    );
    expect([...answered]).toEqual([
      ["client_trust", "trust"],
      ["cost", "offer"],
    ]);
  });
});
