import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "../../../tests/setup/fake-db";
import type { ScriptContent } from "../contracts";
import type { ModelClient } from "../extract/model";
import { SCRIPT_V1 } from "../playbook/script-v1";
import { answeredByScript } from "./doubts";
import {
  applyChange,
  approveProposal,
  chooseStep,
  countsText,
  draftProblem,
  editedLines,
  getProposal,
  openProposals,
  openProposalsCount,
  refreshProposals,
  rejectProposal,
  spokenLinesOf,
} from "./proposals";
import { LEARNING_SETTINGS } from "./settings";

let database: FakeDb;
vi.mock("../db", async (original) => ({
  ...(await original<typeof import("../db")>()),
  db: () => database.client,
}));

const lead = { name: "TEST Lead #abc123", role: "sales_lead" as const };
const salesperson = { name: "TEST Person #abc123", role: "salesperson" as const };
const stepIds = (script: ScriptContent) => script.steps.map((s) => s.id);
const stepOf = (script: ScriptContent, id: string) =>
  script.steps.find((s) => s.id === id) as ScriptContent["steps"][number] & {
    say?: string[];
    answersDoubts?: string[];
  };

describe("the spoken words of a stored step", () => {
  it("are its list of lines when it has one", () => {
    expect(spokenLinesOf({ text: '"TEST old."', say: ["TEST one.", "TEST two."] })).toEqual([
      "TEST one.",
      "TEST two.",
    ]);
  });

  it("are the quoted parts of the text in an older version, the instruction left out", () => {
    expect(spokenLinesOf({ text: '"TEST one." "TEST two." If no: do not record.' })).toEqual([
      "TEST one.",
      "TEST two.",
    ]);
    expect(spokenLinesOf({ text: "No quoted words here.", say: ["TEST", 4] })).toEqual([]);
  });
});

describe("the guard on a drafted wording", () => {
  const approved = [
    "0 GBP to join, no platform fees, no minimum volume, no exclusivity",
    "It's free to join, and you earn a share of our commission.",
  ];

  it("passes a draft that says only what the approved texts say", () => {
    expect(
      draftProblem(["It is free to join and there are no platform fees."], approved),
    ).toBeNull();
  });

  it.each([
    ["a number that is not approved", ["It costs 25 to join, with no fees."], "(25)"],
    ["a number word that is not approved", ["Joining is free and takes two minutes."], '"two"'],
    ["a claim word that is not approved", ["Joining is free and we are regulated."], '"regulated"'],
    [
      "a percent sign that is not approved",
      ["Joining is free and you keep a good % of it."],
      '"%"',
    ],
    ["a money sign that is not approved", ["Joining is free, not £ at all."], '"£"'],
    ["an open gap", ["Joining is free for [name] as well."], "a gap or a web address"],
    [
      "a web address",
      ["Joining is free, see www.example.test for more."],
      "a gap or a web address",
    ],
    ["a sentence that is too short", ["Free."], "too short or too long"],
    [
      "a sentence that is too long",
      [`Joining is free ${"and free ".repeat(60)}.`],
      "too short or too long",
    ],
  ])("refuses %s, and says which", (_what, lines, expected) => {
    expect(draftProblem(lines, approved)).toContain(expected);
  });

  it("refuses an empty draft and one with more sentences than allowed", () => {
    expect(draftProblem([], approved)).toBe("the draft was empty");
    const many = Array.from(
      { length: LEARNING_SETTINGS.maxProposedLines + 1 },
      () => "It is free to join.",
    );
    expect(draftProblem(many, approved)).toBe("the draft had too many sentences");
  });

  it("allows a number or a claim only when the approved text has that very one", () => {
    expect(draftProblem(["It is 0 GBP to join, with no exclusivity."], approved)).toBeNull();
    expect(draftProblem(["It is 10 GBP to join."], approved)).toContain("(10)");
    expect(draftProblem(["There is no fee to join."], approved)).toContain('"fee"');
  });
});

describe("where the new words go", () => {
  it("is the step the doubt most often followed in the calls", () => {
    const evidence = [
      { after_step: "trust" },
      { after_step: "offer" },
      { after_step: "offer" },
      { after_step: null },
    ];
    expect(chooseStep(SCRIPT_V1, "cost", evidence)).toEqual({
      stepId: "offer",
      action: "add_line",
    });
  });

  it("is the earlier step of the script on a tie", () => {
    expect(
      chooseStep(SCRIPT_V1, "cost", [{ after_step: "offer" }, { after_step: "trust" }]),
    ).toEqual({ stepId: "trust", action: "add_line" });
  });

  it("is the step the doubt usually follows when the calls do not say, or name a step this script does not have", () => {
    expect(
      chooseStep(SCRIPT_V1, "other_broker", [{ after_step: null }, { after_step: "made_up_step" }]),
    ).toEqual({ stepId: "question", action: "add_line" });
  });

  it("is a new step after the last ordinary one when the script has neither", () => {
    const short = {
      ...SCRIPT_V1,
      steps: SCRIPT_V1.steps.filter((s) =>
        ["who_and_why", "permission", "next_step", "not_interested"].includes(s.id),
      ),
    };
    expect(chooseStep(short, "cost", [])).toEqual({ stepId: "permission", action: "add_step" });
  });
});

describe("the counts under a suggestion", () => {
  const counts = (
    calls_raised: number,
    calls_analysed: number,
    simulated_calls_raised: number,
    simulated_calls_analysed: number,
  ) =>
    countsText({ calls_raised, calls_analysed, simulated_calls_raised, simulated_calls_analysed });

  it("say simulated when every analysed call was simulated", () => {
    expect(counts(6, 20, 6, 20)).toBe("Raised in 6 of 20 simulated calls");
  });

  it("say plain calls when none was simulated", () => {
    expect(counts(3, 9, 0, 0)).toBe("Raised in 3 of 9 calls");
  });

  it("say how many were simulated when the calls are mixed", () => {
    expect(counts(4, 12, 1, 5)).toBe("Raised in 4 of 12 calls (1 of the 4 were simulated)");
  });
});

describe("the script with the new words", () => {
  const change = {
    doubtType: "cost",
    action: "add_line" as const,
    stepId: "offer",
    lines: ["TEST it is free to join."],
  };

  it("adds the words to the end of the one step and marks that the step answers the doubt", () => {
    const applied = applyChange(SCRIPT_V1, change);
    const before = SCRIPT_V1.steps.find((s) => s.id === "offer")!;
    expect(applied.before).toEqual(before.say);
    expect(applied.after).toEqual([...before.say, "TEST it is free to join."]);
    expect(applied.stepId).toBe("offer");
    expect(applied.title).toBe(before.title);
    const after = stepOf(applied.content, "offer");
    expect(after.say).toEqual(applied.after);
    expect(after.text).toBe(applied.after.map((l) => `"${l}"`).join(" "));
    expect(answeredByScript(applied.content).get("cost")).toBe("offer");
  });

  it("changes no other step and never the script it started from", () => {
    const original = JSON.stringify(SCRIPT_V1);
    const applied = applyChange(SCRIPT_V1, change);
    expect(JSON.stringify(SCRIPT_V1)).toBe(original);
    expect(stepIds(applied.content)).toEqual(stepIds(SCRIPT_V1));
    for (const step of SCRIPT_V1.steps.filter((s) => s.id !== "offer"))
      expect(stepOf(applied.content, step.id)).toEqual(step);
    expect(applied.content.doubts).toEqual(SCRIPT_V1.doubts);
  });

  it("keeps the instruction of the step after its spoken words", () => {
    const applied = applyChange(SCRIPT_V1, { ...change, stepId: "recording" });
    const before = SCRIPT_V1.steps.find((s) => s.id === "recording")!;
    expect(stepOf(applied.content, "recording").text).toBe(
      `"${before.say[0]}" "TEST it is free to join." ${before.instruction}`,
    );
  });

  it("a second answer in the same step keeps the first", () => {
    const once = applyChange(SCRIPT_V1, change);
    const twice = applyChange(once.content, {
      ...change,
      doubtType: "earnings",
      lines: ["TEST you earn a share."],
    });
    expect(twice.before).toEqual(once.after);
    expect(stepOf(twice.content, "offer").answersDoubts).toEqual(["cost", "earnings"]);
    expect(
      applyChange(twice.content, change).content.steps.find((s) => s.id === "offer"),
    ).toMatchObject({ answersDoubts: ["cost", "earnings"] });
  });

  it("adds a step of its own right after the named step, with an id that is not taken", () => {
    const applied = applyChange(SCRIPT_V1, { ...change, action: "add_step", stepId: "trust" });
    expect(applied.stepId).toBe("answer_cost");
    expect(applied.title).toBe(`Answer: ${SCRIPT_V1.doubts.find((d) => d.id === "cost")!.doubt}`);
    expect(applied.before).toEqual([]);
    const ids = stepIds(applied.content);
    expect(ids[ids.indexOf("trust") + 1]).toBe("answer_cost");
    expect(answeredByScript(applied.content).get("cost")).toBe("answer_cost");
    expect(
      applyChange(applied.content, { ...change, action: "add_step", stepId: "trust" }).stepId,
    ).toBe("answer_cost_2");
  });

  it("adds the step at the end when the named step is gone", () => {
    const applied = applyChange(SCRIPT_V1, { ...change, stepId: "made_up_step" });
    expect(stepIds(applied.content).at(-1)).toBe("answer_cost");
  });
});

describe("the sales lead's own wording", () => {
  it("is one spoken line per line of text, without quotes, doubled spaces or empty lines", () => {
    expect(editedLines(' "TEST first   line." \r\n\n  TEST second line.  ')).toEqual([
      "TEST first line.",
      "TEST second line.",
    ]);
    expect(editedLines(["  TEST   a. ", ""])).toEqual(["TEST a."]);
  });

  it("is nothing when nothing was written", () => {
    expect(editedLines(undefined)).toEqual([]);
    expect(editedLines(null)).toEqual([]);
    expect(editedLines("  \n ")).toEqual([]);
  });
});

// ---- with a made-up database ------------------------------------------------------------------------

const VERSION = 4;
const call = (n: number) => `call-${n}`;
const NEW_ROW = { script_proposal: { status: "open", created_at: "2026-03-04T09:00:00Z" } };

function seed(
  raisedIn: number,
  analysedCalls: number,
  over: { type?: string; answered?: boolean; simulated?: boolean } = {},
): FakeDb {
  const simulated = over.simulated ?? true;
  return fakeDb(
    {
      script_version: [{ version: VERSION, line: "main", content: SCRIPT_V1 }],
      call_transcript: Array.from({ length: analysedCalls }, (_, i) => ({
        call_id: call(i),
        status: "analysed",
        is_simulated: simulated,
        sales_call: { script_version: VERSION },
      })),
      call_doubt: Array.from({ length: raisedIn }, (_, i) => ({
        id: `doubt-${i}`,
        call_id: call(i),
        doubt_type: over.type ?? "cost",
        after_step: "offer",
        is_simulated: simulated,
        script_version: VERSION,
        answered: over.answered ?? false,
        quote: `TEST quote ${i}`,
      })),
      sales_call: Array.from({ length: analysedCalls }, (_, i) => ({
        id: call(i),
        firm_id: `firm-${i}`,
      })),
      script_proposal: [],
      script_proposal_call: [],
    },
    { latest_script_version: () => VERSION },
    NEW_ROW,
  );
}
const noModel = { models: { draft: null } };

describe("when a doubt becomes a suggestion", () => {
  it("does not, while it was raised in fewer calls than the threshold", async () => {
    database = seed(LEARNING_SETTINGS.proposalMinCalls - 1, 10);
    expect(await refreshProposals(noModel)).toEqual({
      scriptVersion: VERSION,
      callsAnalysed: 10,
      created: [],
      updated: [],
    });
    expect(database.tables.script_proposal).toEqual([]);
  });

  it("does, once it was raised and not answered in that many calls, with the counts and the calls behind it", async () => {
    database = seed(LEARNING_SETTINGS.proposalMinCalls, 10);
    const result = await refreshProposals(noModel);
    expect(result.created).toHaveLength(1);
    expect(database.tables.script_proposal).toHaveLength(1);
    expect(database.tables.script_proposal[0]).toMatchObject({
      script_version: VERSION,
      doubt_type: "cost",
      step_id: "offer",
      action: "add_line",
      threshold: LEARNING_SETTINGS.proposalMinCalls,
      calls_raised: 3,
      calls_analysed: 10,
      simulated_calls_raised: 3,
      simulated_calls_analysed: 10,
      wording_source: "approved_answer",
      proposed_lines: [SCRIPT_V1.doubts.find((d) => d.id === "cost")!.answer],
      reason:
        'Accountants raised "Does it cost anything?" in 3 of 10 analysed calls, and script version 4 did not answer it.',
    });
    expect(database.tables.script_proposal_call.map((l) => l.call_id)).toEqual([
      call(0),
      call(1),
      call(2),
    ]);
  });

  it("counts a call once, however often the doubt came up in it", async () => {
    database = seed(2, 10);
    database.tables.call_doubt.push(
      { ...database.tables.call_doubt[0], id: "doubt-again" },
      { ...database.tables.call_doubt[1], id: "doubt-again-2" },
    );
    expect((await refreshProposals(noModel)).created).toEqual([]);
  });

  it("does not count a doubt the salesperson answered, a doubt outside the list, or a call on another script version", async () => {
    database = seed(5, 10, { answered: true });
    expect((await refreshProposals(noModel)).created).toEqual([]);
    database = seed(5, 10, { type: "other" });
    expect((await refreshProposals(noModel)).created).toEqual([]);
    database = seed(5, 10);
    for (const doubt of database.tables.call_doubt) doubt.script_version = VERSION - 1;
    expect((await refreshProposals(noModel)).created).toEqual([]);
  });

  it("uses the threshold a caller gives instead of the usual one", async () => {
    database = seed(1, 4);
    expect((await refreshProposals({ ...noModel, minCalls: 1 })).created).toHaveLength(1);
  });

  it("running again writes no second suggestion, and brings the counts of the open one up to date", async () => {
    database = seed(3, 10);
    const first = await refreshProposals(noModel);
    database.tables.call_transcript.push({
      call_id: call(10),
      status: "analysed",
      is_simulated: false,
      sales_call: { script_version: VERSION },
    });
    database.tables.call_doubt.push({
      id: "doubt-new",
      call_id: call(10),
      doubt_type: "cost",
      after_step: "offer",
      is_simulated: false,
      script_version: VERSION,
      answered: false,
    });
    const second = await refreshProposals(noModel);
    expect(second).toMatchObject({ created: [], updated: first.created });
    expect(database.tables.script_proposal).toHaveLength(1);
    expect(database.tables.script_proposal[0]).toMatchObject({
      calls_raised: 4,
      calls_analysed: 11,
      simulated_calls_raised: 3,
      simulated_calls_analysed: 10,
    });
    expect(database.tables.script_proposal_call).toHaveLength(4);
  });

  it("leaves a decided suggestion exactly as the sales lead saw it", async () => {
    database = seed(3, 10);
    await refreshProposals(noModel);
    database.tables.script_proposal[0].status = "rejected";
    database.tables.call_doubt.push({
      id: "doubt-new",
      call_id: call(3),
      doubt_type: "cost",
      after_step: "offer",
      is_simulated: true,
      script_version: VERSION,
      answered: false,
    });
    expect(await refreshProposals(noModel)).toMatchObject({ created: [], updated: [] });
    expect(database.tables.script_proposal[0].calls_raised).toBe(3);
    expect(database.tables.script_proposal_call).toHaveLength(3);
  });

  it("suggests no wording for a doubt only the company can answer", async () => {
    database = seed(3, 10, { type: "fca" });
    await refreshProposals(noModel);
    expect(database.tables.script_proposal[0]).toMatchObject({
      doubt_type: "fca",
      proposed_lines: [],
      wording_source: "needs_capzy",
    });
  });
});

describe("the wording of a new suggestion", () => {
  const draft =
    (text: string): ModelClient =>
    async () => ({ ok: true, text });
  const wordingAfter = async (model: ModelClient) => {
    database = seed(3, 10);
    await refreshProposals({ models: { draft: model } });
    return database.tables.script_proposal[0] as {
      proposed_lines: string[];
      wording_source: string;
      wording_note: string | null;
    };
  };
  const approvedAnswer = SCRIPT_V1.doubts.find((d) => d.id === "cost")!.answer;

  it("is the model's when it stays within the approved answer", async () => {
    const row = await wordingAfter(
      draft('{"lines":["It is free to join, and there are no platform fees."]}'),
    );
    expect(row).toMatchObject({
      proposed_lines: ["It is free to join, and there are no platform fees."],
      wording_source: "model",
      wording_note: null,
    });
  });

  it("is the approved answer itself when the model adds a number, with the reason noted", async () => {
    const row = await wordingAfter(
      draft('{"lines":["It is free to join and you get 500 pounds."]}'),
    );
    expect(row.proposed_lines).toEqual([approvedAnswer]);
    expect(row.wording_source).toBe("approved_answer");
    expect(row.wording_note).toContain("(500)");
  });

  it("is the approved answer itself when the model does not answer or cannot be read", async () => {
    const silent = await wordingAfter(async () => ({ ok: false, reason: "TEST timeout" }));
    expect(silent).toMatchObject({
      proposed_lines: [approvedAnswer],
      wording_source: "approved_answer",
    });
    expect(silent.wording_note).toContain("TEST timeout");
    expect(await wordingAfter(draft("Here you go!"))).toMatchObject({
      proposed_lines: [approvedAnswer],
      wording_source: "approved_answer",
    });
  });
});

describe("what the review page reads", () => {
  beforeEach(async () => {
    database = seed(3, 10);
    await refreshProposals(noModel);
  });

  it("shows the one step as it is and as it would be, the calls behind it, and that they were simulated", async () => {
    const [view] = await openProposals();
    const offer = SCRIPT_V1.steps.find((s) => s.id === "offer")!;
    expect(view).toMatchObject({
      status: "open",
      scriptVersion: VERSION,
      doubtType: "cost",
      doubt: "Does it cost anything?",
      action: "add_line",
      step: {
        id: "offer",
        title: offer.title,
        currentLines: offer.say,
        proposedLines: [...offer.say, view.addedLines[0]],
      },
      countsText: "Raised in 3 of 10 simulated calls",
      simulatedOnly: true,
      decision: null,
      approvedAnswer: { text: view.addedLines[0], needsCapzy: false },
    });
    expect(view.evidence).toEqual(
      [0, 1, 2].map((i) => ({
        callId: call(i),
        firmId: `firm-${i}`,
        isSimulated: true,
        quote: `TEST quote ${i}`,
        afterStep: "offer",
      })),
    );
    expect(await openProposalsCount()).toBe(1);
  });

  it("shows a decided suggestion with its decision and the final words, and no longer counts it as open", async () => {
    Object.assign(database.tables.script_proposal[0], {
      status: "approved",
      decided_by: lead.name,
      decided_at: "2026-03-04T10:00:00Z",
      decision_reason: null,
      final_lines: ["TEST final words."],
      edited: true,
      result_version: VERSION + 1,
    });
    const view = (await getProposal(String(database.tables.script_proposal[0].id)))!;
    expect(view.addedLines).toEqual(["TEST final words."]);
    expect(view.step.proposedLines.at(-1)).toBe("TEST final words.");
    expect(view.decision).toEqual({
      by: lead.name,
      at: "2026-03-04T10:00:00Z",
      reason: null,
      finalLines: ["TEST final words."],
      edited: true,
      resultVersion: VERSION + 1,
    });
    expect(await openProposalsCount()).toBe(0);
    expect(await openProposals()).toEqual([]);
    expect(await getProposal("made-up-id")).toBeNull();
  });

  it("shows nothing for a script line that has no version", async () => {
    expect(await openProposals({ line: "made-up-line" })).toEqual([]);
    expect(await openProposalsCount({ line: "made-up-line" })).toBe(0);
  });
});

describe("the sales lead's decision", () => {
  let approvals: Record<string, unknown>[];
  let rejections: Record<string, unknown>[];
  let proposalId: string;

  beforeEach(async () => {
    approvals = [];
    rejections = [];
    database = seed(3, 10);
    await refreshProposals(noModel);
    proposalId = String(database.tables.script_proposal[0].id);
    database = fakeDb(
      database.tables,
      {
        approve_proposal: (args) => (
          approvals.push(args),
          { version: VERSION + 1, created: true, approved_by: args.p_actor }
        ),
        reject_proposal: (args) => (
          rejections.push(args),
          { rejected: true, rejected_by: args.p_actor }
        ),
      },
      NEW_ROW,
    );
  });

  it("is refused for a salesperson, and nothing reaches the database", async () => {
    expect(await approveProposal(proposalId, salesperson)).toMatchObject({
      ok: false,
      error: "sales_lead_only",
    });
    expect(await rejectProposal(proposalId, salesperson, "TEST reason")).toMatchObject({
      ok: false,
      error: "sales_lead_only",
    });
    expect(database.rpcCalls).toEqual([]);
  });

  it("approves the proposed words as they are: the next version holds them in the one step", async () => {
    expect(await approveProposal(proposalId, lead)).toEqual({
      ok: true,
      version: VERSION + 1,
      created: true,
      approvedBy: lead.name,
    });
    const proposed = database.tables.script_proposal[0].proposed_lines as string[];
    const sent = approvals[0] as { p_content: ScriptContent; p_change: Record<string, unknown> };
    expect(approvals[0]).toMatchObject({
      p_id: proposalId,
      p_actor: lead.name,
      p_role: "sales_lead",
      p_final_lines: proposed,
      p_edited: false,
    });
    expect(approvals[0].p_summary).toBe(
      'Step "Offer": added an answer to the doubt "Does it cost anything?".',
    );
    expect(stepOf(sent.p_content, "offer").say!.at(-1)).toBe(proposed[0]);
    expect(sent.p_change).toMatchObject({
      doubt_type: "cost",
      action: "add_line",
      step_id: "offer",
      added_lines: proposed,
    });
  });

  it("approves the lead's own wording instead, and records that it was changed", async () => {
    await approveProposal(proposalId, lead, ' "TEST my own   words." \n');
    expect(approvals[0]).toMatchObject({ p_final_lines: ["TEST my own words."], p_edited: true });
    await approveProposal(
      proposalId,
      lead,
      (database.tables.script_proposal[0].proposed_lines as string[]).join("\n"),
    );
    expect(approvals[1]).toMatchObject({ p_edited: false });
  });

  it("asks for words before approving a suggestion that has none", async () => {
    database.tables.script_proposal[0].proposed_lines = [];
    expect(await approveProposal(proposalId, lead, "  ")).toEqual({
      ok: false,
      error: "text_required",
      message: "Write the words the salesperson should say before approving.",
    });
    expect(approvals).toEqual([]);
  });

  it("says so when the suggestion does not exist", async () => {
    expect(await approveProposal("made-up-id", lead)).toMatchObject({
      ok: false,
      error: "proposal_not_found",
    });
  });

  it("turns the database's refusal into the plain message for it, and an unknown failure into 'not saved'", async () => {
    database = fakeDb(database.tables, {
      approve_proposal: () => ({ error: "P0001 script_changed" }),
      reject_proposal: () => ({ error: "TEST connection lost" }),
    });
    expect(await approveProposal(proposalId, lead)).toMatchObject({
      ok: false,
      error: "script_changed",
      message: expect.stringContaining("Nothing was changed"),
    });
    expect(await rejectProposal(proposalId, lead, "TEST reason")).toEqual({
      ok: false,
      error: "failed",
      message: "The decision was NOT saved. TEST connection lost",
    });
  });

  it("rejects with the reason, trimmed and cut to a short text", async () => {
    expect(await rejectProposal(proposalId, lead, `  ${"x".repeat(600)}  `)).toEqual({
      ok: true,
      rejected: true,
      rejectedBy: lead.name,
    });
    expect(rejections[0]).toMatchObject({
      p_id: proposalId,
      p_actor: lead.name,
      p_role: "sales_lead",
    });
    expect(String(rejections[0].p_reason)).toHaveLength(500);
  });
});
