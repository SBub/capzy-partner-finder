import { describe, expect, it } from "vitest";
import { SCRIPT_V1 } from "../playbook/script-v1";
import { DOUBT_TYPES } from "./doubts";
import { PERSONAS, pickPersona, planFor, stableNumber } from "./personas";
import { LEARNING_SETTINGS } from "./settings";

const firmIds = Array.from(
  { length: 400 },
  (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
);
const firmWith = (personaId: string, version = 1) =>
  firmIds.filter((id) => pickPersona(id, version).id === personaId);

describe("the made-up accountants", () => {
  it("each raise one or two doubts from the fixed list, after a step the script has", () => {
    const stepIds = SCRIPT_V1.steps.map((s) => s.id);
    for (const persona of PERSONAS) {
      expect(persona.doubts.length, persona.id).toBeGreaterThanOrEqual(1);
      expect(persona.doubts.length, persona.id).toBeLessThanOrEqual(2);
      for (const doubt of persona.doubts) {
        expect(DOUBT_TYPES as readonly string[], persona.id).toContain(doubt.type);
        expect(stepIds, persona.id).toContain(doubt.afterStep);
      }
    }
    expect(new Set(PERSONAS.map((p) => p.id)).size).toBe(PERSONAS.length);
  });

  it("describe a manner of speaking only: no digit and no company form in what the model is told", () => {
    for (const persona of PERSONAS)
      expect(persona.manner, persona.id).not.toMatch(/\d|\b(ltd|limited|llp|plc)\b/i);
  });
});

describe("choosing the accountant of a call", () => {
  it("gives the same number for the same text, and another for another text", () => {
    expect(stableNumber("persona:abc:1")).toBe(stableNumber("persona:abc:1"));
    expect(stableNumber("persona:abc:1")).not.toBe(stableNumber("persona:abc:2"));
    expect(Number.isInteger(stableNumber(""))).toBe(true);
    expect(stableNumber("")).toBeGreaterThanOrEqual(0);
  });

  it("is fixed by the firm and the script version", () => {
    for (const id of firmIds.slice(0, 50)) expect(pickPersona(id, 1)).toBe(pickPersona(id, 1));
    // A new script version deals the accountants again: not every firm keeps the one it had.
    expect(firmIds.some((id) => pickPersona(id, 1).id !== pickPersona(id, 2).id)).toBe(true);
  });

  it("uses every one of the five across many firms", () => {
    expect(new Set(firmIds.map((id) => pickPersona(id, 1).id))).toEqual(
      new Set(PERSONAS.map((p) => p.id)),
    );
  });
});

describe("what the accountant will do in the call", () => {
  it("raises every doubt of the persona when the script answers none, and ends as the persona ends", () => {
    for (const id of firmWith("cautious_partner")) {
      const plan = planFor(id, 1, new Map());
      expect(plan.raised).toEqual([{ type: "commission_allowed", afterStep: "offer" }]);
      expect(plan.accepted).toEqual([]);
      expect(plan.outcome).toBe("call_back");
      expect(plan.outcomeImprovedByRule).toBe(false);
    }
  });

  it("is the same plan every time for one firm and version", () => {
    const answered = new Map([["commission_allowed", "offer"]]);
    for (const id of firmIds.slice(0, 50))
      expect(planFor(id, 2, answered)).toEqual(planFor(id, 2, answered));
  });

  it("accepts an answered doubt in about three of four calls, and such a call ends one step better", () => {
    const answered = new Map([["commission_allowed", "trust"]]);
    const plans = firmWith("cautious_partner", 2).map((id) => planFor(id, 2, answered));
    const accepting = plans.filter((p) => p.accepted.length > 0);
    const { accept, outOf } = LEARNING_SETTINGS.acceptWhenAnswered;
    expect(plans.length).toBeGreaterThan(40);
    expect(accepting.length / plans.length).toBeGreaterThan(accept / outOf - 0.15);
    expect(accepting.length / plans.length).toBeLessThan(accept / outOf + 0.15);
    for (const plan of accepting) {
      expect(plan.accepted).toEqual([{ type: "commission_allowed", answeredInStep: "trust" }]);
      expect(plan.raised).toEqual([]);
      expect(plan.outcome).toBe("joined");
      expect(plan.outcomeImprovedByRule).toBe(true);
    }
    for (const plan of plans.filter((p) => p.accepted.length === 0)) {
      expect(plan.raised).toHaveLength(1);
      expect(plan.outcome).toBe("call_back");
      expect(plan.outcomeImprovedByRule).toBe(false);
    }
  });

  it("does not accept an answer to a doubt this accountant never had", () => {
    for (const id of firmWith("busy_sole_practitioner")) {
      const plan = planFor(id, 1, new Map([["percentage", "offer"]]));
      expect(plan.accepted).toEqual([]);
      expect(plan.raised.map((d) => d.type)).toEqual(["extra_work"]);
    }
  });

  it("a call that already ends well stays as it is, and says no rule changed it", () => {
    const answered = new Map([
      ["client_trust", "trust"],
      ["commission_allowed", "offer"],
    ]);
    const plans = firmWith("friendly_unsure").map((id) => planFor(id, 1, answered));
    expect(plans.some((p) => p.accepted.length > 0)).toBe(true);
    for (const plan of plans) {
      expect(plan.outcome).toBe("joined");
      expect(plan.outcomeImprovedByRule).toBe(false);
      expect(plan.raised.length + plan.accepted.length).toBe(2);
    }
  });

  it("the not interested accountant asks not to be called again in about one call of three, and no answer changes that", () => {
    const ids = firmWith("not_interested");
    const plans = ids.map((id) => planFor(id, 1, new Map()));
    const stop = plans.filter((p) => p.outcome === "do_not_contact");
    expect(plans.length).toBeGreaterThan(40);
    expect(stop.length / plans.length).toBeGreaterThan(
      1 / LEARNING_SETTINGS.doNotContactOneIn - 0.15,
    );
    expect(stop.length / plans.length).toBeLessThan(1 / LEARNING_SETTINGS.doNotContactOneIn + 0.15);
    expect(
      plans.every((p) => p.outcome === "do_not_contact" || p.outcome === "not_interested"),
    ).toBe(true);

    const answered = ids.map((id) => ({
      before: planFor(id, 1, new Map()),
      after: planFor(id, 1, new Map([["new_company", "trust"]])),
    }));
    for (const { before, after } of answered) {
      if (before.outcome === "do_not_contact") expect(after.outcome).toBe("do_not_contact");
      else if (after.accepted.length > 0) expect(after.outcome).toBe("call_back");
      else expect(after.outcome).toBe("not_interested");
    }
  });
});
