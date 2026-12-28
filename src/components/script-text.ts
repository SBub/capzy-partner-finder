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
