import { describe, expect, it } from "vitest";
import { scriptAsText, stepLabel, type Step } from "@/components/script-text";

const step = (over: Partial<Step>): Step => ({
  id: "x",
  title: "TEST step",
  number: null,
  branch: false,
  when: null,
  say: [],
  instruction: null,
  ...over,
});

const STEPS: Step[] = [
  step({
    id: "gatekeeper",
    title: "Someone else answers",
    branch: true,
    when: "If a receptionist or assistant answers",
    say: ["Hello, may I speak to [name]? It is [me]."],
    instruction: "Wait to be put through.",
  }),
  step({
    id: "who_and_why",
    title: "Who and why",
    number: 1,
    say: ["Hello [name], it is [me].", "I am calling because [true reason from the firm's sheet]."],
  }),
  step({ id: "recording", title: "Recording", number: 2, instruction: "Tick the answer." }),
  step({
    id: "not_interested",
    title: "Not interested",
    number: 3,
    when: "If they are not interested",
    say: ["Thank you for your time."],
  }),
];

describe("the script as one list", () => {
  it("labels a step by its condition when it has one, else by number and title", () => {
    expect(STEPS.map(stepLabel)).toEqual([
      "If a receptionist or assistant answers",
      "1. Who and why",
      "2. Recording",
      "If they are not interested",
    ]);
  });

  it("copies the filled spoken lines in order, branch conditions as plain labels, no instructions", () => {
    const text = scriptAsText(STEPS, {
      theirName: "Testa",
      myName: "TEST Caller",
      reason: "your clients are builders",
    });
    expect(text).toBe(
      [
        "If a receptionist or assistant answers:\nHello, may I speak to Testa? It is TEST Caller.",
        "1. Who and why\nHello Testa, it is TEST Caller.\nI am calling because your clients are builders.",
        "If they are not interested:\nThank you for your time.",
      ].join("\n\n"),
    );
  });

  it("leaves a gap it cannot fill as a plain label", () => {
    expect(scriptAsText([STEPS[1]])).toContain("Hello [their name], it is [your name].");
  });
});
