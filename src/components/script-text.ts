import { fillPlaceholders, piecesToText, type Fill } from "./fill";

/** One step of the script as the call sheet gives it (see `SheetStep` in the playbook). */
export type Step = {
  id: string;
  title: string;
  number: number | null;
  branch: boolean;
  when: string | null;
  say: string[];
  instruction: string | null;
};

export const NO_FILL: Fill = { theirName: null, myName: null, reason: null };

/** The label of a step: its condition when it has one, so a branch reads as a branch; else "N. Title". */
export function stepLabel(step: Step): string {
  if (step.when) return step.when;
  return step.number !== null ? `${step.number}. ${step.title}` : step.title;
}

/** The script as plain text for copying: the filled spoken lines in order, each step under its label. */
export function scriptAsText(steps: Step[], fill: Fill = NO_FILL): string {
  return steps
    .filter((step) => step.say.length > 0)
    .map(
      (step) =>
        `${stepLabel(step)}${step.when ? ":" : ""}\n${step.say.map((line) => piecesToText(fillPlaceholders(line, fill))).join("\n")}`,
    )
    .join("\n\n");
}

const REASON_GAP = /\[true reason[^\]]*\]/i;

/**
 * The script for a firm that has an opening line. In the step that gives the reason for the call
 * (or else the first step), the sentence with the reason gap is left out and the opening line takes
 * its place, as the next thing to say: the firm's own words are the reason. Without a line the steps
 * come back untouched, so a firm that has none sees the script exactly as it is.
 * Pure. `stepId` is the step the line went into.
 */
export function withOpeningLine(
  steps: Step[],
  line: string | null | undefined,
): { steps: Step[]; stepId: string | null } {
  const opening = line?.replace(/\s+/g, " ").trim();
  if (!opening) return { steps, stepId: null };
  const target =
    steps.find((step) => !step.branch && step.say.some((text) => REASON_GAP.test(text))) ??
    steps.find((step) => !step.branch);
  if (!target) return { steps, stepId: null };
  const greeting = target.say
    .map((text) =>
      text
        .split(/(?<=[.!?])\s+/)
        .filter((sentence) => !REASON_GAP.test(sentence))
        .join(" "),
    )
    .filter((text) => text.trim() !== "");
  return {
    steps: steps.map((step) => (step === target ? { ...step, say: [...greeting, opening] } : step)),
    stepId: target.id,
  };
}
