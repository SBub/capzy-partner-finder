import { describe, expect, it } from "vitest";
import {
  callbackMoment,
  explainRecordingRefusal,
  explainResultRefusal,
  explainStartRefusal,
  latestPlace,
  mainDoubtMissing,
  nextFreeFirm,
  resultNotes,
} from "@/lib/actions/call-rules";

const NOW = Date.parse("2030-06-10T15:00:00Z");
const own = (more: Partial<Parameters<typeof explainStartRefusal>[1] & object> = {}) => ({
  status: "new",
  reserved_by: null,
  reserved_until: null,
  callback_owner: null,
  ...more,
});

describe("why a call could not be started, in the salesperson's words", () => {
  it("names the person who is calling the firm right now, without their person id", () => {
    const status = own({
      reserved_by: "TEST Caller #a1b2c3",
      reserved_until: new Date(NOW + 60_000).toISOString(),
    });
    expect(explainStartRefusal("firm_taken", status, NOW)).toBe(
      "TEST Caller is already calling this firm.",
    );
  });

  it("names the owner of a call back once nobody holds the firm", () => {
    const status = own({
      status: "call_back",
      callback_owner: "TEST Owner #d4e5f6",
      reserved_by: "TEST Caller #a1b2c3",
      reserved_until: new Date(NOW - 1).toISOString(),
    });
    expect(explainStartRefusal("firm_taken", status, NOW)).toBe(
      "This call back belongs to TEST Owner.",
    );
  });

  it("says the result when the firm already has a final one", () => {
    expect(explainStartRefusal("firm_taken", own({ status: "joined" }), NOW)).toBe(
      'This firm is already marked "Joined", so it can\'t be called.',
    );
    expect(explainStartRefusal("firm_taken", own({ status: "not_interested" }), NOW)).toContain(
      '"Not interested"',
    );
  });

  it("falls back to general words when the status could not be read or explains nothing", () => {
    expect(explainStartRefusal("firm_taken", null, NOW)).toBe(
      "Someone else is already calling this firm.",
    );
    expect(explainStartRefusal("firm_taken", own(), NOW)).toBe(
      "Someone else is already calling this firm.",
    );
  });

  it("has words for every refusal the database knows", () => {
    expect(explainStartRefusal("called_today", null, NOW)).toContain("again tomorrow");
    expect(explainStartRefusal("do_not_contact", null, NOW)).toContain("asked not to be contacted");
    expect(explainStartRefusal("do_not_call", null, NOW)).toContain("do not call lists");
    expect(explainStartRefusal("firm_not_found", null, NOW)).toBe(
      "This firm is no longer in the list.",
    );
    expect(explainStartRefusal("actor_required", null, NOW)).toContain("sign in again");
  });

  it("never hides an error it does not know, and says nothing was saved", () => {
    expect(explainStartRefusal("connection lost", null, NOW)).toBe(
      "The call could not be started and nothing was saved: connection lost",
    );
  });
});

describe("why an answer or a result was not saved", () => {
  it("explains each refusal of the recording answer", () => {
    expect(explainRecordingRefusal("recording_already_answered")).toContain("can't be changed");
    expect(explainRecordingRefusal("not_your_call")).toContain(
      "Only the person who started this call",
    );
    expect(explainRecordingRefusal("call_closed")).toContain("already closed");
    expect(explainRecordingRefusal("call_not_found")).toBe("This call was not found.");
    expect(explainRecordingRefusal("timeout")).toBe("The recording answer was NOT saved: timeout");
  });

  it("explains each refusal of the result", () => {
    expect(explainResultRefusal("result_already_saved")).toContain("Nothing was changed");
    expect(explainResultRefusal("not_your_call")).toContain(
      "Only the person who started this call",
    );
    expect(explainResultRefusal("callback_date_required")).toBe("Choose a date for the call back.");
    expect(explainResultRefusal("call_not_found")).toBe("This call was not found.");
    expect(explainResultRefusal("do_not_contact is permanent")).toContain("can't change");
    expect(explainResultRefusal("timeout")).toBe("The result was NOT saved: timeout");
  });
});

describe("the date of a call back", () => {
  it("is 09:00 UTC on the chosen day", () => {
    expect(callbackMoment("2030-06-20", NOW)).toEqual({ at: "2030-06-20T09:00:00.000Z" });
  });

  it("accepts today at any hour", () => {
    expect(callbackMoment("2030-06-10", Date.parse("2030-06-10T23:59:00Z"))).toEqual({
      at: "2030-06-10T09:00:00.000Z",
    });
  });

  it("refuses a day in the past", () => {
    expect(callbackMoment("2030-06-08", NOW)).toEqual({
      error: "The call back date is in the past.",
    });
    expect(callbackMoment("2029-12-31", NOW)).toEqual({
      error: "The call back date is in the past.",
    });
  });

  it("refuses a missing date and anything that is not a date", () => {
    for (const text of ["", "20/06/2030", "2030-6-1", "tomorrow", "2030-13-45"]) {
      expect(callbackMoment(text, NOW), text).toEqual({
        error: "Choose a date for the call back.",
      });
    }
  });
});

describe("when the main doubt must be chosen", () => {
  it("is needed when the call was not recorded, also when the recording question was never answered", () => {
    expect(mainDoubtMissing("refused", "not_interested", "")).toBe(true);
    expect(mainDoubtMissing("not_asked", "joined", "")).toBe(true);
  });

  it("is not needed with a recording, for No answer, or once it is chosen", () => {
    expect(mainDoubtMissing("agreed", "not_interested", "")).toBe(false);
    expect(mainDoubtMissing("refused", "no_answer", "")).toBe(false);
    expect(mainDoubtMissing("refused", "joined", "Is there a cost?")).toBe(false);
  });
});

describe("the notes saved with a result", () => {
  it("saves what was typed and marks it as the salesperson's notes", () => {
    expect(
      resultNotes({ text: "Call after the tax deadline", theirQuestions: "How fast is it?" }),
    ).toEqual({
      text: "Call after the tax deadline",
      their_questions: "How fast is it?",
      source: "salesperson_notes",
    });
    expect(resultNotes({ text: "", theirQuestions: "How fast is it?" })).toEqual({
      their_questions: "How fast is it?",
      source: "salesperson_notes",
    });
  });

  it("saves nothing, not an empty note, when nothing was typed", () => {
    expect(resultNotes({ text: "", theirQuestions: "" })).toBeNull();
  });
});

describe("the firm that opens after saving a result", () => {
  const members = [1, 2, 3, 4, 5].map((position) => ({ firm_id: `firm-${position}`, position }));
  const fresh = (firm: number) => ({
    firm_id: `firm-${firm}`,
    status: "new",
    reserved_until: null,
  });

  it("is the next one down the list", () => {
    expect(nextFreeFirm(members, [], { firmId: "firm-2", position: 2 }, NOW)).toBe("firm-3");
  });

  it("skips firms that already have a status and firms someone holds right now", () => {
    const statuses = [
      { firm_id: "firm-3", status: "joined", reserved_until: null },
      { firm_id: "firm-4", status: "new", reserved_until: new Date(NOW + 60_000).toISOString() },
      fresh(5),
    ];
    expect(nextFreeFirm(members, statuses, { firmId: "firm-2", position: 2 }, NOW)).toBe("firm-5");
  });

  it("takes a firm whose reservation has run out", () => {
    const statuses = [
      { firm_id: "firm-3", status: "new", reserved_until: new Date(NOW - 1).toISOString() },
    ];
    expect(nextFreeFirm(members, statuses, { firmId: "firm-2", position: 2 }, NOW)).toBe("firm-3");
  });

  it("goes back to the first free firm from the end of the list, never to the firm just called", () => {
    expect(nextFreeFirm(members, [], { firmId: "firm-5", position: 5 }, NOW)).toBe("firm-1");
    expect(nextFreeFirm([members[0]], [], { firmId: "firm-1", position: 1 }, NOW)).toBeNull();
  });

  it("is nobody when every other firm is taken", () => {
    const statuses = [1, 3, 4, 5].map((firm) => ({
      firm_id: `firm-${firm}`,
      status: "no_answer",
      reserved_until: null,
    }));
    expect(nextFreeFirm(members, statuses, { firmId: "firm-2", position: 2 }, NOW)).toBeNull();
  });
});

describe("the list a firm is shown in after saving", () => {
  const place = (group_id: string, is_demo: boolean, created_at: string) => ({
    group_id,
    position: 1,
    firm_group: { city_key: "testcity", is_demo, created_at },
  });

  it("is the newest real list, before any example list", () => {
    const places = [
      place("example", true, "2030-03-01T00:00:00Z"),
      place("old", false, "2030-01-01T00:00:00Z"),
      place("new", false, "2030-02-01T00:00:00Z"),
    ];
    expect(latestPlace(places)?.group_id).toBe("new");
  });

  it("is an example list only when there is no other", () => {
    expect(latestPlace([place("example", true, "2030-03-01T00:00:00Z")])?.group_id).toBe("example");
  });

  it("reads a group that arrives as a list of one, and gives nothing for a firm in no list", () => {
    const asList = {
      group_id: "g",
      position: 4,
      firm_group: [{ city_key: "testcity", is_demo: false, created_at: "2030-01-01T00:00:00Z" }],
    };
    expect(latestPlace([asList])?.group.city_key).toBe("testcity");
    expect(latestPlace([])).toBeUndefined();
    expect(latestPlace([{ group_id: "g", position: 1, firm_group: [] }])).toBeUndefined();
  });
});
