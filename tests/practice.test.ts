import { describe, expect, it } from "vitest";
import {
  PRACTICE_WORDS,
  practiceStatusText,
  sisterBlock,
  sisterRefusal,
  type PracticeState,
} from "@/components/practice";

const FIRM = "11111111-1111-4111-8111-111111111111";
const SISTER = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2030-06-10T12:00:00Z");

const state = (more: Partial<PracticeState> = {}): PracticeState => ({
  firmId: SISTER,
  name: "TEST SISTER LTD",
  status: "new",
  changedAt: null,
  reservedBy: null,
  reservedUntil: null,
  size: 2,
  readAtMs: NOW,
  ...more,
});

describe("a refused press on Call that is about a sister company", () => {
  it("points to the sister company that was already contacted", () => {
    expect(sisterRefusal({ message: "practice_already_contacted", details: SISTER }, FIRM)).toEqual(
      {
        code: "practice_already_contacted",
        text: PRACTICE_WORDS.practice_already_contacted,
        otherFirmId: SISTER,
      },
    );
    expect(
      sisterRefusal({ message: "practice_already_contacted", details: null }, FIRM)?.otherFirmId,
    ).toBeUndefined();
  });

  it("says a sister is being called now, or was called today, when the database names another company", () => {
    expect(sisterRefusal({ message: "firm_taken", details: SISTER }, FIRM)?.code).toBe(
      "firm_taken",
    );
    expect(sisterRefusal({ message: "called_today", details: ` ${SISTER} ` }, FIRM)?.code).toBe(
      "called_today",
    );
  });

  it("leaves a refusal about the firm itself to the firm's own words", () => {
    expect(sisterRefusal({ message: "firm_taken", details: FIRM }, FIRM)).toBeNull();
    expect(sisterRefusal({ message: "firm_taken" }, FIRM)).toBeNull();
    expect(sisterRefusal({ message: "called_today", details: "" }, FIRM)).toBeNull();
    expect(sisterRefusal({ message: "do_not_contact", details: SISTER }, FIRM)).toBeNull();
  });
});

describe("what the practice says before anyone presses Call", () => {
  it("says nothing for a firm that is alone in its practice, or when the state could not be read", () => {
    expect(sisterBlock(null, FIRM, false)).toBeNull();
    expect(sisterBlock(state({ size: 1, status: "joined" }), FIRM, false)).toBeNull();
  });

  it("blocks while someone holds a sister company, but not while the reservation is this firm's own", () => {
    const held = state({
      reservedBy: "TEST Person #a1b2c3",
      reservedUntil: new Date(NOW + 60_000).toISOString(),
    });
    expect(sisterBlock(held, FIRM, false)?.code).toBe("firm_taken");
    expect(sisterBlock(held, FIRM, true)).toBeNull();
  });

  it("ignores a reservation that has run out", () => {
    expect(
      sisterBlock(
        state({
          reservedBy: "TEST Person #a1b2c3",
          reservedUntil: new Date(NOW - 1).toISOString(),
        }),
        FIRM,
        false,
      ),
    ).toBeNull();
  });

  it("says nothing when the company that speaks for the practice is this firm", () => {
    expect(sisterBlock(state({ firmId: FIRM, status: "joined" }), FIRM, false)).toBeNull();
  });

  it("blocks for a sister that asked not to be contacted", () => {
    expect(sisterBlock(state({ status: "do_not_contact" }), FIRM, false)).toEqual({
      code: "do_not_contact",
      text: PRACTICE_WORDS.do_not_contact,
    });
  });

  it("blocks and points to the sister once it has a call back or a final result", () => {
    for (const status of ["call_back", "joined", "not_interested"]) {
      expect(sisterBlock(state({ status }), FIRM, false), status).toEqual({
        code: "practice_already_contacted",
        text: PRACTICE_WORDS.practice_already_contacted,
        otherFirmId: SISTER,
      });
    }
  });

  it("blocks after a no answer for the rest of that UK day only", () => {
    expect(
      sisterBlock(state({ status: "no_answer", changedAt: "2030-06-10T08:00:00Z" }), FIRM, false)
        ?.code,
    ).toBe("called_today");
    expect(
      sisterBlock(state({ status: "no_answer", changedAt: "2030-06-09T20:00:00Z" }), FIRM, false),
    ).toBeNull();
    expect(sisterBlock(state({ status: "no_answer", changedAt: null }), FIRM, false)).toBeNull();
  });

  it("counts the day in UK time: 23:30 UTC in summer is already the next UK day", () => {
    const justAfterUkMidnight = Date.parse("2030-06-10T23:30:00Z");
    expect(
      sisterBlock(
        state({
          status: "no_answer",
          changedAt: "2030-06-10T22:00:00Z",
          readAtMs: justAfterUkMidnight,
        }),
        FIRM,
        false,
      ),
    ).toBeNull();
    expect(
      sisterBlock(
        state({
          status: "no_answer",
          changedAt: "2030-06-10T23:10:00Z",
          readAtMs: justAfterUkMidnight,
        }),
        FIRM,
        false,
      )?.code,
    ).toBe("called_today");
  });

  it("lets a new sister company through", () => {
    expect(sisterBlock(state(), FIRM, false)).toBeNull();
  });
});

describe("the practice status in words", () => {
  it("gives the status and when it changed", () => {
    expect(
      practiceStatusText(state({ status: "no_answer", changedAt: "2030-01-15T14:10:00Z" })),
    ).toBe("No answer, 15 Jan 14:10");
  });

  it("gives the status alone when no change is saved, and an unknown status as it is", () => {
    expect(practiceStatusText(state({ status: "joined" }))).toBe("Joined");
    expect(practiceStatusText(state({ status: "something_new" }))).toBe("something_new");
  });
});
