import { createHash } from "node:crypto";
import type { DoubtType } from "./doubts";
import { LEARNING_SETTINGS } from "./settings";

/**
 * The made-up accountants of the simulated calls.
 *
 * HONESTY NOTE, on purpose in the code: these five people do not exist and their doubts were chosen by us.
 * A simulated call proves that the pipeline works (webhook, storage, analysis with verified quotes,
 * suggestion, approval, new version). It proves nothing about what accountants think. The insight
 * can only come from real calls.
 */
export type Outcome = "joined" | "call_back" | "not_interested" | "do_not_contact";

export type Persona = {
  id: string;
  /** For the screens. */
  label: string;
  /** For the model that words the lines. Describes a manner of speaking, never a firm. */
  manner: string;
  /** One or two doubts from the fixed list, each raised right after a step of the script. */
  doubts: { type: DoubtType; afterStep: string }[];
  outcome: Outcome;
};

export const PERSONAS: readonly Persona[] = [
  {
    id: "busy_sole_practitioner",
    label: "Busy sole practitioner",
    manner:
      "Runs the practice alone and is in the busiest weeks of the year. Polite, short sentences, wants to get back to work.",
    doubts: [{ type: "extra_work", afterStep: "permission" }],
    outcome: "call_back",
  },
  {
    id: "cautious_partner",
    label: "Cautious partner, worried about the rules on commission",
    manner:
      "Careful and precise. Follows the rules of their professional body to the letter and does not want to do anything they might have to explain later.",
    doubts: [{ type: "commission_allowed", afterStep: "offer" }],
    outcome: "call_back",
  },
  {
    id: "already_refers",
    label: "Partner who already refers clients to a broker",
    manner:
      "Experienced and matter-of-fact. Already has an arrangement that works and sees little reason to change it.",
    doubts: [
      { type: "other_broker", afterStep: "question" },
      { type: "percentage", afterStep: "offer" },
    ],
    outcome: "not_interested",
  },
  {
    id: "friendly_unsure",
    label: "Friendly, but unsure what clients would see",
    manner:
      "Warm and open to the idea. Protective of their clients and wants to picture exactly what a client would experience.",
    doubts: [
      { type: "client_trust", afterStep: "trust" },
      { type: "commission_allowed", afterStep: "offer" },
    ],
    outcome: "joined",
  },
  {
    id: "not_interested",
    label: "Not interested",
    manner: "Courteous but firm. Has not heard of the company and does not want anything new.",
    doubts: [{ type: "new_company", afterStep: "trust" }],
    outcome: "not_interested",
  },
];

/** A whole number from a fixed hash of the text. Same text, same number, on every machine. */
export function stableNumber(text: string): number {
  return createHash("sha256").update(text, "utf8").digest().readUInt32BE(0);
}

/** The persona of a call: fixed by the firm and the script version, so a second run gives the same call. No randomness. */
export function pickPersona(firmId: string, scriptVersion: number): Persona {
  return PERSONAS[stableNumber(`persona:${firmId}:${scriptVersion}`) % PERSONAS.length];
}

export type PersonaPlan = {
  persona: Persona;
  /** Doubts the accountant raises, with the step they follow. */
  raised: { type: DoubtType; afterStep: string }[];
  /** Doubts the script version already answers and this accountant accepts, with the step that answers them. */
  accepted: { type: DoubtType; answeredInStep: string }[];
  outcome: Outcome;
  /** True when the simulator's rule changed the outcome. Shown, never hidden. */
  outcomeImprovedByRule: boolean;
};

const ONE_STEP_BETTER: Record<Outcome, Outcome> = {
  do_not_contact: "do_not_contact",
  not_interested: "call_back",
  call_back: "joined",
  joined: "joined",
};

/**
 * What this made-up accountant will do in this call.
 * `answered`: the doubts the call's script version answers in its spoken lines (doubt type -> step id).
 * The rule is LEARNING_SETTINGS.acceptWhenAnswered; see the note there.
 */
export function planFor(
  firmId: string,
  scriptVersion: number,
  answered: Map<string, string>,
): PersonaPlan {
  const persona = pickPersona(firmId, scriptVersion);
  const rule = LEARNING_SETTINGS.acceptWhenAnswered;
  const raised: PersonaPlan["raised"] = [];
  const accepted: PersonaPlan["accepted"] = [];
  for (const doubt of persona.doubts) {
    const step = answered.get(doubt.type);
    const accepts =
      step !== undefined &&
      stableNumber(`accept:${firmId}:${scriptVersion}:${doubt.type}`) % rule.outOf < rule.accept;
    if (accepts) accepted.push({ type: doubt.type, answeredInStep: step });
    else raised.push(doubt);
  }
  let outcome = persona.outcome;
  if (
    persona.id === "not_interested" &&
    stableNumber(`stop:${firmId}:${scriptVersion}`) % LEARNING_SETTINGS.doNotContactOneIn === 0
  ) {
    outcome = "do_not_contact";
  }
  const improved = accepted.length > 0 ? ONE_STEP_BETTER[outcome] : outcome;
  return {
    persona,
    raised,
    accepted,
    outcome: improved,
    outcomeImprovedByRule: improved !== outcome,
  };
}
