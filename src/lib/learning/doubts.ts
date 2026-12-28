import type { Doubt, ScriptContent } from "../contracts";
import { SCRIPT_V1 } from "../playbook/script-v1";

/**
 * The fixed list of doubt types. They are the ids of the playbook's doubts-and-answers
 * (src/lib/playbook/script-v1.ts); a test checks the two lists stay equal. "other" is for a doubt
 * the list does not know: it is stored and counted, and never turns into a suggestion by itself.
 */
export const DOUBT_TYPES = [
  "client_trust",
  "extra_work",
  "cost",
  "earnings",
  "credit_score",
  "commission_allowed",
  "fca",
  "other_broker",
  "new_company",
  "percentage",
] as const;
export type DoubtType = (typeof DOUBT_TYPES)[number];
export const OTHER_DOUBT = "other";

export function isDoubtType(value: unknown): value is DoubtType {
  return typeof value === "string" && (DOUBT_TYPES as readonly string[]).includes(value);
}

/** The doubt as the playbook words it, e.g. "Am I allowed to take commission?". */
export function doubtLabel(type: string, script?: ScriptContent): string {
  if (type === OTHER_DOUBT) return "Another doubt";
  return playbookDoubt(type, script)?.doubt ?? type;
}

/** The playbook entry of a doubt: from the given script version first, else from the starting script. */
export function playbookDoubt(type: string, script?: ScriptContent): Doubt | undefined {
  return script?.doubts?.find((d) => d.id === type) ?? SCRIPT_V1.doubts.find((d) => d.id === type);
}

/** Where a new line goes when the calls do not tell us: the step this doubt most naturally follows. */
export const DEFAULT_STEP_FOR_DOUBT: Record<DoubtType, string> = {
  client_trust: "trust",
  extra_work: "offer",
  cost: "offer",
  earnings: "offer",
  credit_score: "offer",
  commission_allowed: "offer",
  fca: "offer",
  other_broker: "question",
  new_company: "trust",
  percentage: "offer",
};

type StepWithAnswers = { id: string; answersDoubts?: unknown };

/**
 * Which doubts a script version answers in its spoken lines, and in which step.
 * Written only when a sales lead approves a suggestion: the changed step carries `answersDoubts`.
 * Version 1 has none.
 */
export function answeredByScript(script: ScriptContent): Map<string, string> {
  const map = new Map<string, string>();
  for (const step of script.steps as StepWithAnswers[]) {
    if (!Array.isArray(step.answersDoubts)) continue;
    for (const type of step.answersDoubts)
      if (typeof type === "string" && !map.has(type)) map.set(type, step.id);
  }
  return map;
}
