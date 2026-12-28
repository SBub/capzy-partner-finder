import { describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "../../../tests/setup/fake-db";
import { SCRIPT_V1 } from "../playbook/script-v1";
import { getCallLearning, versionComparison } from "./queries";
import { SIMULATED_NOTICE, SIMULATOR_RULE_TEXT, TEMPLATE_NOTICE } from "./settings";

let database: FakeDb;
vi.mock("../db", async (original) => ({
  ...(await original<typeof import("../db")>()),
  db: () => database.client,
}));

const version = (n: number, over: Record<string, unknown> = {}) => ({
  version: n,
  line: "main",
  content: SCRIPT_V1,
  approved_by: "TEST Lead",
  approved_at: "2026-03-01T09:00:00Z",
  change_summary: null,
  change: null,
  based_on_simulated_calls: false,
  ...over,
});
const call = (id: string, script_version: number, result: string | null, is_simulated = true) => ({
  id,
  script_version,
  result,
  is_simulated,
});
const doubt = (
  id: string,
  call_id: string,
  script_version: number,
  doubt_type: string,
  answered = false,
  is_simulated = true,
) => ({ id, call_id, script_version, doubt_type, answered, is_simulated });

describe("version 1 against version 2: the numbers of the Results page", () => {
  it("counts calls, endings and doubts per script version, simulated and real apart", async () => {
    database = fakeDb({
      script_version: [
        version(1),
        version(2, {
          change_summary: "TEST summary",
          based_on_simulated_calls: true,
          change: {
            doubt_type: "cost",
            step_id: "offer",
            added_lines: ["TEST new line."],
            step_before: ["TEST before."],
            step_after: ["TEST before.", "TEST new line."],
          },
        }),
        version(7, { line: "another-line" }),
      ],
      sales_call: [
        call("c1", 1, "joined"),
        call("c2", 1, "call_back"),
        call("c3", 1, "call_back", false),
        call("c4", 1, null),
        call("c5", 2, "joined"),
        call("c6", 2, "joined"),
        call("c7", 7, "joined"),
      ],
      call_transcript: [
        { call_id: "c1", status: "analysed" },
        { call_id: "c2", status: "analysed" },
        { call_id: "c3", status: "analysed" },
        { call_id: "c4", status: "received" },
        { call_id: "c5", status: "analysed" },
        { call_id: "c6", status: "failed" },
      ],
      call_doubt: [
        doubt("d1", "c1", 1, "cost"),
        doubt("d2", "c1", 1, "cost"),
        doubt("d3", "c2", 1, "cost", true),
        doubt("d4", "c3", 1, "cost", false, false),
        doubt("d5", "c2", 1, "other"),
        doubt("d6", "c1", 1, "client_trust"),
        doubt("d7", "c5", 2, "cost", true),
        doubt("d8", "c7", 7, "fca"),
      ],
    });
    const result = await versionComparison();

    expect(result.simulatedOnly).toBe(false);
    expect(result.note).toBe(SIMULATOR_RULE_TEXT);
    expect(result.versions.map((v) => v.version)).toEqual([1, 2]);

    const [one, two] = result.versions;
    expect(one.calls).toEqual({ simulated: 3, real: 1 });
    expect(one.analysed).toEqual({ simulated: 2, real: 1 });
    expect(one.outcomes).toEqual({
      joined: { simulated: 1, real: 0 },
      call_back: { simulated: 1, real: 1 },
      open: { simulated: 1, real: 0 },
    });
    expect(one.changes).toEqual([]);
    // In the order of the fixed list, "other" last. A call counts once per doubt, however often it came up.
    expect(
      one.doubts.map((d) => [d.type, d.callsRaised, d.callsNotAnswered, d.simulatedCallsRaised]),
    ).toEqual([
      ["client_trust", 1, 1, 1],
      ["cost", 3, 2, 2],
      ["other", 1, 1, 1],
    ]);
    expect(one.doubts.find((d) => d.type === "cost")!.label).toBe("Does it cost anything?");
    expect(one.doubts.find((d) => d.type === "other")!.label).toBe("Another doubt");

    expect(two).toMatchObject({
      calls: { simulated: 2, real: 0 },
      analysed: { simulated: 1, real: 0 },
      outcomes: { joined: { simulated: 2, real: 0 } },
      changeSummary: "TEST summary",
      basedOnSimulatedCalls: true,
      changes: [
        {
          doubtType: "cost",
          stepId: "offer",
          addedLines: ["TEST new line."],
          stepBefore: ["TEST before."],
          stepAfter: ["TEST before.", "TEST new line."],
        },
      ],
    });
    expect(two.doubts).toEqual([
      {
        type: "cost",
        label: "Does it cost anything?",
        callsRaised: 1,
        callsNotAnswered: 0,
        simulatedCallsRaised: 1,
      },
    ]);
  });

  it("reads every shape a version's changes were saved in: none, one, and a set promoted together", async () => {
    const saved = (doubt_type: string, step_id: string) => ({
      doubt_type,
      step_id,
      added_lines: [`TEST ${doubt_type}.`],
      step_before: [],
      step_after: [`TEST ${doubt_type}.`],
    });
    database = fakeDb({
      script_version: [
        version(1),
        version(2, { change: saved("cost", "offer") }),
        version(3, { change: { changes: [saved("fca", "trust"), saved("earnings", "offer")] } }),
      ],
    });
    const { versions } = await versionComparison();
    expect(versions.map((v) => v.changes.map((c) => `${c.stepId}:${c.doubtType}`))).toEqual([
      [],
      ["offer:cost"],
      ["trust:fca", "offer:earnings"],
    ]);
    expect(versions[2].changes[0]).toEqual({
      doubtType: "fca",
      stepId: "trust",
      addedLines: ["TEST fca."],
      stepBefore: [],
      stepAfter: ["TEST fca."],
    });
  });

  it("says so when every call counted was simulated", async () => {
    database = fakeDb({
      script_version: [version(1)],
      sales_call: [call("c1", 1, "joined")],
      call_transcript: [],
      call_doubt: [],
    });
    expect((await versionComparison()).simulatedOnly).toBe(true);
  });

  it("is an empty table for a script line without a version", async () => {
    database = fakeDb({ script_version: [version(1)] });
    expect(await versionComparison({ line: "made-up-line" })).toEqual({
      simulatedOnly: true,
      note: SIMULATOR_RULE_TEXT,
      versions: [],
    });
  });
});

describe("what the call page shows about the conversation", () => {
  const CALL = {
    id: "c1",
    actor: "TEST Person A",
    script_version: 1,
    recording: "agreed",
    is_simulated: true,
    result: null,
  };
  const transcript = (over: Record<string, unknown> = {}) => ({
    call_id: "c1",
    status: "analysed",
    status_reason: null,
    source: "simulator",
    is_simulated: true,
    meta: {
      persona: "cautious_partner",
      written: "template",
      implied_result: "call_back",
      outcome_improved_by_rule: true,
    },
    lines: [
      { speaker: "Note", text: "TEST note." },
      { speaker: "TEST Person A", text: "TEST offer.", step: "offer" },
      { speaker: "Accountant (simulated)", text: "TEST what does it cost?" },
    ],
    received_at: "2026-03-04T10:00:00Z",
    delete_after: "2026-06-02T10:00:00Z",
    text_deleted_at: null,
    analysed_at: "2026-03-04T10:01:00Z",
    doubts_rejected: 1,
    ...over,
  });
  const tables = (
    callOver: Record<string, unknown> = {},
    transcripts: unknown[] = [transcript()],
  ) => ({
    sales_call: [{ ...CALL, ...callOver }],
    call_transcript: transcripts as Record<string, unknown>[],
    script_version: [version(1)],
    call_doubt: [
      {
        id: "d2",
        call_id: "c1",
        doubt_type: "other",
        quote: null,
        line_index: 5,
        after_step: "find_out",
        answered: true,
      },
      {
        id: "d1",
        call_id: "c1",
        doubt_type: "cost",
        quote: "what does it cost?",
        line_index: 3,
        after_step: "offer",
        answered: false,
      },
      {
        id: "d9",
        call_id: "another-call",
        doubt_type: "fca",
        quote: "TEST",
        line_index: 1,
        after_step: null,
        answered: false,
      },
    ],
  });

  it("is nothing for a call that does not exist", async () => {
    database = fakeDb(tables());
    expect(await getCallLearning("made-up-call")).toBeNull();
  });

  it("offers the simulated conversation only for a simulated call with recording agreed and no transcript yet", async () => {
    database = fakeDb(tables({}, []));
    expect(await getCallLearning("c1")).toEqual({
      callId: "c1",
      isSimulated: true,
      noTranscriptReason: null,
      canSimulate: true,
      transcript: null,
      doubts: [],
    });
    database = fakeDb(tables({ is_simulated: false }, []));
    expect(await getCallLearning("c1")).toMatchObject({
      canSimulate: false,
      noTranscriptReason: null,
    });
    database = fakeDb(tables({ recording: "refused" }, []));
    expect(await getCallLearning("c1")).toMatchObject({
      canSimulate: false,
      noTranscriptReason: "recording_refused",
    });
    database = fakeDb(tables({ result: "not_recorded" }, []));
    expect(await getCallLearning("c1")).toMatchObject({
      canSimulate: false,
      noTranscriptReason: "call_not_recorded",
    });
    database = fakeDb(tables());
    expect(await getCallLearning("c1")).toMatchObject({ canSimulate: false });
  });

  it("shows a simulated transcript with its notices, whose line is whose, and the doubts in the order they were said", async () => {
    database = fakeDb(tables());
    const learning = (await getCallLearning("c1"))!;
    expect(learning.transcript).toMatchObject({
      status: "analysed",
      notice: SIMULATED_NOTICE,
      written: "template",
      templateNotice: TEMPLATE_NOTICE,
      persona: {
        id: "cautious_partner",
        label: "Cautious partner, worried about the rules on commission",
      },
      impliedResult: "call_back",
      outcomeImprovedByRule: true,
      doubtsRejected: 1,
    });
    expect(learning.transcript!.lines).toEqual([
      { number: 1, speaker: "Note", role: "note", text: "TEST note.", step: null },
      {
        number: 2,
        speaker: "TEST Person A",
        role: "salesperson",
        text: "TEST offer.",
        step: "offer",
      },
      {
        number: 3,
        speaker: "Accountant (simulated)",
        role: "accountant",
        text: "TEST what does it cost?",
        step: null,
      },
    ]);
    expect(learning.doubts).toEqual([
      {
        id: "d1",
        type: "cost",
        label: "Does it cost anything?",
        quote: "what does it cost?",
        lineNumber: 3,
        afterStep: "offer",
        afterStepTitle: "Offer",
        answered: false,
      },
      {
        id: "d2",
        type: "other",
        label: "Another doubt",
        quote: null,
        lineNumber: 5,
        afterStep: "find_out",
        afterStepTitle: "Find out",
        answered: true,
      },
    ]);
  });

  it("shows nothing of the simulator on a transcript that is not simulated, whatever its extra information claims", async () => {
    database = fakeDb(tables({ is_simulated: false }, [transcript({ is_simulated: false })]));
    expect((await getCallLearning("c1"))!.transcript).toMatchObject({
      notice: null,
      written: null,
      templateNotice: null,
      persona: null,
      impliedResult: null,
    });
  });

  it("ignores extra information it does not know, and keeps the rest once the text was deleted", async () => {
    database = fakeDb(
      tables({}, [
        transcript({
          meta: { persona: "made_up", written: "by hand", implied_result: "won" },
          lines: null,
          text_deleted_at: "2026-06-02T10:00:00Z",
        }),
      ]),
    );
    const learning = (await getCallLearning("c1"))!;
    expect(learning.transcript).toMatchObject({
      persona: null,
      written: null,
      templateNotice: null,
      impliedResult: null,
      outcomeImprovedByRule: false,
      lines: null,
      textDeletedAt: "2026-06-02T10:00:00Z",
      notice: SIMULATED_NOTICE,
    });
    expect(learning.doubts).toHaveLength(2);
  });
});
