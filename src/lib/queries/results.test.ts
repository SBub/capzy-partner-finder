import { describe, expect, it } from "vitest";
import { summariseResults, type CallRow } from "./results";

let n = 0;
function call(firm: string, result: string | null, o: Partial<CallRow> = {}): CallRow {
  n += 1;
  return {
    id: `call-${n}`,
    firm_id: firm,
    script_version: 1,
    is_simulated: true,
    started_at: "2000-01-01T10:00:00Z",
    ended_at: result ? "2000-01-01T10:04:00Z" : null,
    result,
    ...o,
  };
}
const none = new Map<string, never>();

describe("the numbers of the Results page", () => {
  it("no calls: every number is zero and no chart has a row", () => {
    expect(summariseResults([], none, none, [])).toEqual({
      callsWithResult: 0,
      callsReached: 0,
      callsJoined: 0,
      callsWithoutResult: 0,
      firmsCalled: 0,
      firmsInLists: 0,
      firmsReached: 0,
      firmsJoined: 0,
      byType: [],
      byEstimate: [],
      realCallMs: 0,
    });
  });

  it("counts calls and firms apart: two calls to one firm are two calls and one firm", () => {
    const calls = [
      call("f1", "no_answer"),
      call("f1", "joined"),
      call("f2", "not_interested"),
      call("f3", "call_back"),
      call("f4", "do_not_contact"),
      call("f5", "no_answer"),
      call("f6", null),
    ];
    const r = summariseResults(calls, none, none, []);
    expect(r.callsWithResult).toBe(6);
    expect(r.callsWithoutResult).toBe(1);
    expect(r.firmsCalled).toBe(6);
    // "No answer" is a result, but nobody was spoken to.
    expect(r.callsReached).toBe(4);
    expect(r.firmsReached).toBe(4);
    expect(r.callsJoined).toBe(1);
    expect(r.firmsJoined).toBe(1);
  });

  it("a result that is not one of the five is not counted as a result", () => {
    const r = summariseResults(
      [call("f1", "something_else"), call("f2", "joined")],
      none,
      none,
      [],
    );
    expect(r.callsWithResult).toBe(1);
    expect(r.firmsCalled).toBe(2);
  });

  it("by type of firm: the type at first contact, 'not confirmed' when none was kept, rows without calls left out", () => {
    const sizes = new Map([
      ["f1", "solo"],
      ["f2", "solo"],
      ["f3", "small_team"],
    ]);
    const r = summariseResults(
      [
        call("f1", "joined"),
        call("f2", "no_answer"),
        call("f2", "not_interested"),
        call("f3", "call_back"),
        call("f9", "joined"),
        call("f3", null),
      ],
      sizes,
      none,
      [],
    );
    expect(r.byType.map((row) => [row.key, row.label, row.total])).toEqual([
      ["solo", "Solo", 3],
      ["small_team", "Small team", 1],
      ["not_confirmed", "Size not confirmed", 1],
    ]);
    expect(r.byType[0].outcomes).toEqual({
      joined: 1,
      call_back: 0,
      not_interested: 1,
      no_answer: 1,
      do_not_contact: 0,
    });
    // Every counted call is in exactly one row.
    expect(r.byType.reduce((sum, row) => sum + row.total, 0)).toBe(r.callsWithResult);
  });

  it("by estimate: 30 and 70 belong to the middle band, and a firm without an estimate is in no band", () => {
    const estimates = new Map([
      ["a", 29],
      ["b", 30],
      ["c", 70],
      ["d", 71],
      ["e", 0],
    ]);
    const calls = [
      call("a", "joined"),
      call("b", "joined"),
      call("b", "no_answer"),
      call("c", "not_interested"),
      call("d", "joined"),
      call("e", "call_back"),
      call("x", "joined"),
    ];
    const r = summariseResults(calls, none, estimates, []);
    expect(r.byEstimate).toEqual([
      { key: "under_30", label: "Under 30 clients", joined: 1, notJoined: 1, total: 2 },
      { key: "30_to_70", label: "30 to 70 clients", joined: 1, notJoined: 2, total: 3 },
      { key: "over_70", label: "Over 70 clients", joined: 1, notJoined: 0, total: 1 },
    ]);
  });

  it("a band without calls has no row", () => {
    const r = summariseResults([call("a", "joined")], none, new Map([["a", 100]]), []);
    expect(r.byEstimate.map((row) => row.key)).toEqual(["over_70"]);
  });

  it("firms in lists: every firm of a list where calling has started, plus called firms outside any list", () => {
    const members = [
      { group_id: "g1", firm_id: "f1" },
      { group_id: "g1", firm_id: "f2" },
      { group_id: "g1", firm_id: "f3" },
      { group_id: "g2", firm_id: "f7" },
      { group_id: "g2", firm_id: "f8" },
    ];
    // f1 is in list g1, f9 is in no list. Nobody of list g2 was called.
    const r = summariseResults(
      [call("f1", "joined"), call("f9", "no_answer")],
      none,
      none,
      members,
    );
    expect(r.firmsCalled).toBe(2);
    expect(r.firmsInLists).toBe(4);
  });

  it("call time: real calls only, from Call pressed to result saved; a call still open adds nothing", () => {
    const calls = [
      call("f1", "joined", {
        is_simulated: false,
        started_at: "2000-01-01T10:00:00Z",
        ended_at: "2000-01-01T10:05:00Z",
      }),
      call("f2", "no_answer", {
        is_simulated: false,
        started_at: "2000-01-01T11:00:00Z",
        ended_at: "2000-01-01T11:00:30Z",
      }),
      call("f3", "joined", {
        is_simulated: true,
        started_at: "2000-01-01T12:00:00Z",
        ended_at: "2000-01-01T13:00:00Z",
      }),
      call("f4", null, { is_simulated: false }),
    ];
    expect(summariseResults(calls, none, none, []).realCallMs).toBe(5 * 60_000 + 30_000);
  });

  it("a clock that went backwards never gives negative call time", () => {
    const odd = call("f1", "joined", {
      is_simulated: false,
      started_at: "2000-01-01T10:05:00Z",
      ended_at: "2000-01-01T10:00:00Z",
    });
    expect(summariseResults([odd], none, none, []).realCallMs).toBe(0);
  });
});
