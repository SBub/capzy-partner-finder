import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/server";

/**
 * Who may do what, checked on the server before anything else happens. The signed-in person is set by the
 * test; the functions behind each action are replaced by ones that only note that they were reached, so a
 * refusal is proven by nothing having been reached.
 */
let actor: Actor = { name: "TEST Person #a1b2c3", displayName: "TEST Person", role: "salesperson" };
const reached: string[] = [];
let searchRun: { status: string } | null = { status: "done" };
const reach =
  <T>(name: string, result: T) =>
  async (...args: unknown[]) => {
    reached.push(
      `${name}(${args.map((arg) => (typeof arg === "string" ? arg : typeof arg === "object" && arg && "name" in arg ? "actor" : JSON.stringify(arg))).join(", ")})`,
    );
    return result;
  };

vi.mock("@/lib/auth/server", () => ({ requireActor: async () => actor }));
vi.mock("next/cache", () => ({ refresh: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@/lib/analytics/server", () => ({ trackServer: async () => undefined }));
let nothingToRetry = false;
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  db: () => ({
    rpc: async (name: string, args: unknown) => ({
      data: await reach(name, !nothingToRetry)(args),
      error: null,
    }),
  }),
}));
vi.mock("@/lib/background/due", () => ({ notifyDueWork: reach("notifyDueWork", undefined) }));
vi.mock("@/lib/learning/group", () => ({
  simulateGroup: reach("simulateGroup", {
    ok: true,
    done: true,
    processed: [],
    skipped: [],
    problems: [],
    progress: {},
  }),
  resetSimulation: reach("resetSimulation", { ok: true, callsRemoved: 0 }),
  simulationProgress: reach("simulationProgress", { analysing: 0 }),
}));
vi.mock("@/lib/learning/proposals", () => ({
  approveProposal: reach("approveProposal", {
    ok: true,
    approved: false,
    approvedBy: "TEST Lead #d4e5f6",
  }),
  withdrawApproval: reach("withdrawApproval", { ok: true, withdrawn: true }),
  promoteApproved: reach("promoteApproved", {
    ok: true,
    version: 2,
    created: true,
    promotedBy: "TEST Lead #d4e5f6",
    added: [],
  }),
  rejectProposal: reach("rejectProposal", {
    ok: true,
    rejected: false,
    rejectedBy: "TEST Lead #d4e5f6",
  }),
  getProposal: async () => null,
}));
vi.mock("@/lib/learning/queries", () => ({ getCallLearning: reach("getCallLearning", null) }));
vi.mock("@/lib/learning/simulate", () => ({
  simulateConversation: reach("simulateConversation", {
    ok: false,
    reason: "not_simulated",
    message: "made-up",
  }),
}));
vi.mock("@/lib/search", () => ({
  cityKey: (label: string) => label.toLowerCase().replaceAll(" ", "-"),
  getSearchRun: async () => searchRun,
  startSearch: reach("startSearch", { alreadyRunning: false }),
}));
vi.mock("@/lib/actions/first-group", () => ({
  ensureFirstGroup: reach("ensureFirstGroup", undefined),
}));

const learning = await import("@/lib/actions/learning");
const search = await import("@/lib/actions/search");

const ID = "11111111-1111-4111-8111-111111111111";
const lead: Actor = { name: "TEST Lead #d4e5f6", displayName: "TEST Lead", role: "sales_lead" };
const salesperson: Actor = {
  name: "TEST Person #a1b2c3",
  displayName: "TEST Person",
  role: "salesperson",
};
const SHOWN = { baseVersion: 1, suggestions: [{ id: ID, lines: ["Made-up wording."] }] };
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

beforeEach(() => {
  reached.length = 0;
  nothingToRetry = false;
  actor = salesperson;
  searchRun = { status: "done" };
});

describe("what only a sales lead may do", () => {
  const leadOnly: [string, () => Promise<unknown>][] = [
    ["simulate a list", () => learning.simulateGroupStepAction(ID)],
    ["reset the simulation", () => learning.resetSimulationAction(ID)],
    ["approve a suggestion", () => learning.approveProposalAction(ID, "Made-up wording.")],
    ["withdraw an approval", () => learning.withdrawApprovalAction(ID)],
    ["promote the approved suggestions", () => learning.promoteApprovedAction(SHOWN)],
    ["reject a suggestion", () => learning.rejectProposalAction(ID, "Made-up reason")],
  ];

  it.each(leadOnly)(
    "refuses a salesperson who tries to %s, and nothing happens",
    async (_what, action) => {
      expect(await action()).toEqual({
        ok: false,
        error: "sales_lead_only",
        message: "Only a sales lead can do this. Nothing was changed.",
      });
      expect(reached).toEqual([]);
    },
  );

  it.each(leadOnly)("lets a sales lead %s", async (_what, action) => {
    actor = lead;
    expect(await action()).toMatchObject({ ok: true });
    expect(reached).toHaveLength(1);
  });

  it("answers a salesperson who asks where a list's simulation stands with nothing, and a sales lead with the counts", async () => {
    expect(await learning.simulationProgressAction(ID)).toBeNull();
    expect(reached).toEqual([]);
    actor = lead;
    expect(await learning.simulationProgressAction(ID)).toEqual({ analysing: 0 });
    expect(reached).toEqual([`simulationProgress(${ID})`]);
  });

  it("refuses a salesperson who tries to make the first list, and lets a sales lead", async () => {
    expect(await search.pickFirstGroupAction({}, form({ cityKey: "testcity" }))).toEqual({
      error: "Only the sales lead can make the list.",
    });
    expect(reached).toEqual([]);
    actor = lead;
    expect(await search.pickFirstGroupAction({}, form({ cityKey: "testcity" }))).toEqual({});
    expect(reached).toEqual(["ensureFirstGroup(testcity, TEST Lead #d4e5f6)"]);
  });
});

describe("what every signed-in person may do, salesperson or sales lead", () => {
  it.each([
    ["a salesperson", salesperson],
    ["a sales lead", lead],
  ])("%s may simulate the conversation of one call", async (_who, person) => {
    actor = person;
    await learning.simulateCallAction(ID);
    expect(reached).toEqual([`simulateConversation(${ID})`]);
  });

  it.each([
    ["a salesperson", salesperson],
    ["a sales lead", lead],
  ])("%s may ask for the analysis of one call again", async (_who, person) => {
    actor = person;
    expect(await learning.retryAnalysisAction(ID)).toEqual({ asked: true });
    expect(reached).toEqual([`request_analysis({"p_call_id":"${ID}"})`, `notifyDueWork(${ID})`]);
  });

  it("a second press of Retry finds nothing to ask for, and wakes nobody", async () => {
    nothingToRetry = true;
    expect(await learning.retryAnalysisAction(ID)).toEqual({ asked: false });
    expect(reached).toEqual([`request_analysis({"p_call_id":"${ID}"})`]);
  });

  it("looking at a call only reads it: the page starts no analysis", async () => {
    await learning.callLearningAction(ID);
    expect(reached).toEqual([`getCallLearning(${ID})`]);
  });
});

describe("what is checked before the work starts", () => {
  it("refuses an id that is not one of ours, for every action, without reaching the database", async () => {
    actor = lead;
    expect(await learning.simulateGroupStepAction("1; drop table")).toMatchObject({
      ok: false,
      error: "group_not_found",
    });
    expect(await learning.resetSimulationAction("")).toMatchObject({
      ok: false,
      error: "group_not_found",
    });
    expect(await learning.approveProposalAction("not-an-id")).toMatchObject({
      ok: false,
      error: "proposal_not_found",
    });
    expect(await learning.withdrawApprovalAction("not-an-id")).toMatchObject({
      ok: false,
      error: "proposal_not_found",
    });
    expect(await learning.rejectProposalAction("not-an-id", "Made-up reason")).toMatchObject({
      ok: false,
      error: "proposal_not_found",
    });
    expect(await learning.simulateCallAction("not-an-id")).toMatchObject({
      ok: false,
      reason: "call_not_found",
    });
    expect(await learning.callLearningAction("not-an-id")).toBeNull();
    expect(await learning.retryAnalysisAction("not-an-id")).toBeNull();
    expect(await learning.simulationProgressAction("not-an-id")).toBeNull();
    expect(reached).toEqual([]);
  });

  it("refuses a promotion whose list is not what the page sends, without reaching the database", async () => {
    actor = lead;
    const [one] = SHOWN.suggestions;
    for (const bad of [
      null,
      {},
      { ...SHOWN, baseVersion: 1.5 },
      { ...SHOWN, baseVersion: "1" },
      { ...SHOWN, suggestions: [] },
      { ...SHOWN, suggestions: Array.from({ length: 51 }, () => one) },
      { ...SHOWN, suggestions: [{ ...one, id: "not-an-id" }] },
      { ...SHOWN, suggestions: [{ ...one, lines: [] }] },
      { ...SHOWN, suggestions: [{ ...one, lines: ["  "] }] },
      { ...SHOWN, suggestions: [{ ...one, lines: [7] }] },
    ])
      expect(
        await learning.promoteApprovedAction(bad as typeof SHOWN),
        JSON.stringify(bad)?.slice(0, 120),
      ).toMatchObject({ ok: false, error: "approvals_changed" });
    expect(reached).toEqual([]);
  });

  it("does not reject a suggestion without a reason", async () => {
    actor = lead;
    expect(await learning.rejectProposalAction(ID, "   ")).toEqual({
      ok: false,
      error: "reason_required",
      message: "Give a short reason for rejecting.",
    });
    expect(reached).toEqual([]);
  });

  it("makes the first list only once the search has finished", async () => {
    actor = lead;
    for (const run of [null, { status: "running" }, { status: "failed" }]) {
      searchRun = run;
      expect(await search.pickFirstGroupAction({}, form({ cityKey: "testcity" }))).toEqual({
        error: "The search for this city has not finished yet.",
      });
    }
    expect(reached).toEqual([]);
  });
});

describe("starting a search from the City box", () => {
  it("starts it for the typed city with tidy spaces, in the name of the person, and opens that city", async () => {
    await expect(search.startSearchAction({}, form({ city: "  New   Example " }))).rejects.toThrow(
      "redirect:/?city=new-example",
    );
    expect(reached).toEqual(["startSearch(New Example, TEST Person #a1b2c3)"]);
  });

  it("asks for a city name of 2 to 60 characters and starts nothing otherwise", async () => {
    for (const city of ["", " E ", "E".repeat(61)]) {
      expect(await search.startSearchAction({}, form({ city })), city).toEqual({
        error: "Please type the name of a UK city.",
      });
    }
    expect(reached).toEqual([]);
  });
});
