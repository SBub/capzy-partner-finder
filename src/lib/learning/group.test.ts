import { describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "../../../tests/setup/fake-db";
import { resetSimulation, simulateGroup, simulationProgress, unfinished } from "./group";
import { LEARNING_SETTINGS } from "./settings";

let database: FakeDb;
vi.mock("../db", async (original) => ({
  ...(await original<typeof import("../db")>()),
  db: () => database.client,
}));

const lead = { name: "TEST Lead #abc123", role: "sales_lead" as const };
const salesperson = { name: "TEST Person #abc123", role: "salesperson" as const };

describe("a call of 'Simulate the list' that still has a stage to do", () => {
  const call = {
    auto_run: true,
    is_simulated: true,
    result: null as string | null,
    ended_at: null as string | null,
  };
  const ended = { ...call, result: "joined", ended_at: "2026-03-04T10:00:00Z" };

  it("is one without a transcript or without a result", () => {
    expect(unfinished(call, false)).toBe(true);
    expect(unfinished(call, true)).toBe(true);
    expect(unfinished(ended, false)).toBe(true);
  });

  it("is not one that has both: its analysis is the background worker's", () => {
    expect(unfinished(ended, true)).toBe(false);
  });

  it("is never a call a person started, a call that is not simulated, or one closed without a result", () => {
    expect(unfinished({ ...call, auto_run: false }, false)).toBe(false);
    expect(unfinished({ ...call, is_simulated: false }, false)).toBe(false);
    expect(unfinished({ ...call, result: "not_recorded" }, false)).toBe(false);
  });
});

const member = (n: number) => ({ group_id: "g1", firm_id: `firm-${n}`, position: n });
const call = (id: string, firm: number, over: Record<string, unknown> = {}) => ({
  id,
  firm_id: `firm-${firm}`,
  actor: lead.name,
  script_version: 1,
  is_simulated: true,
  auto_run: true,
  recording: "agreed",
  started_at: `2026-03-04T10:0${firm}:00Z`,
  ended_at: "2026-03-04T10:30:00Z",
  result: "joined",
  ...over,
});

function seed(): FakeDb {
  return fakeDb(
    {
      suggestion_check: [
        { id: "s1", script_version: 1, done_at: "2026-03-04T11:00:00Z" },
        { id: "s2", script_version: 2, done_at: null },
      ],
      firm_group: [{ id: "g1" }],
      group_member: [
        member(3),
        member(1),
        member(2),
        member(4),
        member(5),
        { group_id: "another-group", firm_id: "firm-9", position: 1 },
      ],
      sales_call: [
        call("c1", 1),
        call("c2", 2, { script_version: 2, ended_at: null, result: null }),
        call("c3", 3, { is_simulated: false, auto_run: false }),
        call("c4", 4, { script_version: 2 }),
        call("c9", 9),
      ],
      call_transcript: [
        { call_id: "c1", status: "analysed", attempts: 1 },
        { call_id: "c2", status: "received", attempts: 0 },
        { call_id: "c4", status: "failed", attempts: 3 },
        { call_id: "c3", status: "analysed", attempts: 1 },
      ],
      script_version: [
        { version: 1, line: "main" },
        { version: 2, line: "main" },
      ],
      script_proposal: [
        { id: "p1", status: "open", script_version: 2 },
        { id: "p2", status: "rejected", script_version: 2 },
      ],
    },
    { latest_script_version: () => 2 },
  );
}

describe("where the simulation of one list stands", () => {
  it("is counted from the saved calls and transcripts of the list's firms only", async () => {
    database = seed();
    expect(await simulationProgress("g1")).toEqual({
      total: 5,
      simulated: 3,
      withTranscript: 3,
      withResult: 2,
      analysed: 1,
      analysisFailed: 1,
      analysing: 1,
      suggestionCheckWaiting: true,
      notStarted: 1,
      realCalls: 1,
      scriptVersions: [1, 2],
      openProposals: 1,
      runInProgress: null,
    });
  });

  it("counts a failed analysis as still waiting while it has attempts left, and only an open check of the newest version", async () => {
    database = seed();
    database.tables.call_transcript[2].attempts = LEARNING_SETTINGS.analysisMaxAttempts - 1;
    database.tables.suggestion_check[1].done_at = "2026-03-04T11:00:00Z";
    database.tables.suggestion_check[0].done_at = null;
    expect(await simulationProgress("g1")).toMatchObject({
      analysing: 2,
      suggestionCheckWaiting: false,
    });
  });

  it("is the same when the caller passes the members it has already read", async () => {
    database = seed();
    const firmIds = [1, 2, 3, 4, 5].map((n) => `firm-${n}`);
    expect(await simulationProgress("g1", { firmIds })).toEqual(await simulationProgress("g1"));
  });

  it("is nothing for a list that does not exist", async () => {
    database = seed();
    expect(await simulationProgress("made-up-group")).toBeNull();
  });

  it("is all zeros for a list nobody simulated", async () => {
    database = fakeDb(
      {
        firm_group: [{ id: "g1" }],
        group_member: [member(1), member(2)],
        sales_call: [],
        call_transcript: [],
        script_version: [],
        script_proposal: [],
      },
      { latest_script_version: () => 1 },
    );
    expect(await simulationProgress("g1")).toEqual({
      total: 2,
      simulated: 0,
      withTranscript: 0,
      withResult: 0,
      analysed: 0,
      analysisFailed: 0,
      analysing: 0,
      suggestionCheckWaiting: false,
      notStarted: 2,
      realCalls: 0,
      scriptVersions: [],
      openProposals: 0,
      runInProgress: null,
    });
  });

  it("says who is running the list while that run's lease is fresh, and nobody once it has expired", async () => {
    const soon = new Date(Date.now() + 60_000).toISOString();
    database = seed();
    database.tables.simulation_run = [{ group_id: "g1", run_by: lead.name, expires_at: soon }];
    expect((await simulationProgress("g1"))?.runInProgress).toEqual({ by: lead.name, until: soon });
    database.tables.simulation_run = [
      { group_id: "g1", run_by: lead.name, expires_at: new Date(Date.now() - 1000).toISOString() },
    ];
    expect((await simulationProgress("g1"))?.runInProgress).toBeNull();
    database.tables.simulation_run = [{ group_id: "another-group", run_by: "x", expires_at: soon }];
    expect((await simulationProgress("g1"))?.runInProgress).toBeNull();
  });
});

describe("who may simulate and reset", () => {
  it("only a sales lead: a salesperson changes nothing", async () => {
    database = seed();
    expect(await simulateGroup("g1", salesperson)).toEqual({
      ok: false,
      error: "sales_lead_only",
      message: "Only a sales lead can simulate the list. Nothing was changed.",
    });
    expect(await resetSimulation("g1", salesperson)).toEqual({
      ok: false,
      error: "sales_lead_only",
      message: "Only a sales lead can reset the simulation. Nothing was changed.",
    });
    expect(database.rpcCalls).toEqual([]);
  });

  it("says so when the list does not exist", async () => {
    database = seed();
    expect(await simulateGroup("made-up-group", lead)).toEqual({
      ok: false,
      error: "group_not_found",
      message: "This list was not found.",
    });
    database = fakeDb({}, { reset_simulation: () => ({ error: "P0001 group_not_found" }) });
    expect(await resetSimulation("made-up-group", lead)).toEqual({
      ok: false,
      error: "group_not_found",
      message: "This list was not found.",
    });
  });
});

/** The run's lease, as the database answers when nobody else holds the list. */
const LEASE = {
  claim_simulation_run: () => ({ held: true }),
  release_simulation_run: () => true,
};

describe("one run per list", () => {
  const tables = () => ({
    firm_group: [{ id: "g1" }],
    group_member: [member(1)],
    sales_call: [],
    call_transcript: [],
    script_version: [{ version: 1, line: "main" }],
    script_proposal: [],
  });

  it("refuses with the holder's name while another lead runs the list, and starts nothing", async () => {
    database = fakeDb(tables(), {
      claim_simulation_run: () => ({ held: false, run_by: "Robin #0a0a0a" }),
    });
    expect(await simulateGroup("g1", lead)).toEqual({
      ok: false,
      error: "run_in_progress",
      message:
        "Robin is running the simulated calls of this list right now. Nothing was changed; try again in a minute or two.",
      runBy: "Robin #0a0a0a",
    });
    expect(database.rpcCalls).toEqual([
      {
        name: "claim_simulation_run",
        args: {
          p_group_id: "g1",
          p_actor: lead.name,
          p_lease_seconds: LEARNING_SETTINGS.simulationLeaseSeconds,
        },
      },
    ]);
  });

  it("keeps the lease while firms are waiting and gives it back when the list is done", async () => {
    database = fakeDb(tables(), {
      ...LEASE,
      latest_script_version: () => 1,
      start_simulated_call: () => ({ error: "TEST connection lost" }),
    });
    expect(await simulateGroup("g1", lead)).toMatchObject({ ok: true, done: false });
    expect(database.rpcCalls.map((c) => c.name)).not.toContain("release_simulation_run");

    database = fakeDb(
      {
        ...tables(),
        sales_call: [call("c1", 1)],
        call_transcript: [{ call_id: "c1", status: "analysed", attempts: 1 }],
      },
      { ...LEASE, latest_script_version: () => 1 },
    );
    expect(await simulateGroup("g1", lead)).toMatchObject({ ok: true, done: true });
    expect(database.rpcCalls).toContainEqual({
      name: "release_simulation_run",
      args: { p_group_id: "g1", p_actor: lead.name },
    });
  });

  it("holds the list longer than one request can take", () => {
    expect(LEARNING_SETTINGS.simulationLeaseSeconds * 1000).toBeGreaterThan(
      LEARNING_SETTINGS.simulateBudgetMs * 2,
    );
  });
});

describe("simulate the list, one request", () => {
  it("lists a firm the call rules refuse as skipped with the rule's name, and another failure as a problem", async () => {
    database = fakeDb(
      {
        firm_group: [{ id: "g1" }],
        group_member: [member(1), member(2), member(3)],
        sales_call: [],
        call_transcript: [],
        script_version: [{ version: 1, line: "main" }],
        script_proposal: [],
      },
      {
        ...LEASE,
        latest_script_version: () => 1,
        start_simulated_call: (args) => ({
          error:
            args.p_firm_id === "firm-1"
              ? "P0001: do_not_contact"
              : args.p_firm_id === "firm-2"
                ? "P0001: called_today"
                : "TEST connection lost",
        }),
      },
    );
    const result = await simulateGroup("g1", lead, { limit: 10 });
    expect(result).toMatchObject({
      ok: true,
      processed: [],
      skipped: [
        { firmId: "firm-1", reason: "do_not_contact" },
        { firmId: "firm-2", reason: "called_today" },
      ],
      problems: [{ firmId: "firm-3", message: "TEST connection lost" }],
      // The refused firms are not waiting; the one that failed is tried again by the next request.
      remaining: 1,
      done: false,
    });
    expect(
      database.rpcCalls.filter((c) => c.name === "start_simulated_call").map((c) => c.args),
    ).toEqual(
      [1, 2, 3].map((n) => ({ p_firm_id: `firm-${n}`, p_actor: lead.name, p_script_version: 1 })),
    );
  });

  it("is done when every firm has a finished call or was refused, and starts nothing for a firm that has a call", async () => {
    database = fakeDb(
      {
        firm_group: [{ id: "g1" }],
        group_member: [member(1), member(2)],
        sales_call: [call("c1", 1), call("c2", 2, { is_simulated: false, auto_run: false })],
        call_transcript: [{ call_id: "c1", status: "analysed", attempts: 1 }],
        script_version: [{ version: 1, line: "main" }],
        script_proposal: [],
      },
      { ...LEASE, latest_script_version: () => 1 },
    );
    expect(await simulateGroup("g1", lead)).toMatchObject({
      ok: true,
      done: true,
      remaining: 0,
      processed: [],
      skipped: [],
      problems: [],
    });
    expect(database.rpcCalls.map((c) => c.name)).toEqual([
      "claim_simulation_run",
      "latest_script_version",
      "release_simulation_run",
      "latest_script_version",
    ]);
  });

  it("stops taking new firms at the limit of one request, and never takes more than ten", async () => {
    const tables = () => ({
      firm_group: [{ id: "g1" }],
      group_member: Array.from({ length: 15 }, (_, i) => member(i + 1)),
      sales_call: [],
      call_transcript: [],
      script_version: [{ version: 1, line: "main" }],
      script_proposal: [],
    });
    const rpc = {
      ...LEASE,
      latest_script_version: () => 1,
      start_simulated_call: () => ({ error: "TEST connection lost" }),
    };
    database = fakeDb(tables(), rpc);
    expect(await simulateGroup("g1", lead, { limit: 2 })).toMatchObject({
      problems: [{ firmId: "firm-1" }, { firmId: "firm-2" }],
      remaining: 15,
    });
    database = fakeDb(tables(), rpc);
    const many = await simulateGroup("g1", lead, { limit: 50 });
    expect(many.ok && many.problems).toHaveLength(10);
    database = fakeDb(tables(), rpc);
    const usual = await simulateGroup("g1", lead);
    expect(usual.ok && usual.problems).toHaveLength(LEARNING_SETTINGS.simulateBatch);
  });
});

describe("resetting the simulation", () => {
  it("reports what the database removed and what it kept", async () => {
    database = fakeDb(
      {},
      {
        reset_simulation: () => ({
          calls_removed: 20,
          firms_restored: 18,
          proposals_removed: 2,
          versions_removed: [2],
          kept_versions: [3],
          profiles_removed: 20,
        }),
      },
    );
    expect(await resetSimulation("g1", lead)).toEqual({
      ok: true,
      callsRemoved: 20,
      firmsRestored: 18,
      proposalsRemoved: 2,
      versionsRemoved: [2],
      keptVersions: [3],
      profilesRemoved: 20,
    });
    expect(database.rpcCalls).toEqual([{ name: "reset_simulation", args: { p_group_id: "g1" } }]);
  });

  it("says loudly that nothing was reset when the database refuses", async () => {
    database = fakeDb({}, { reset_simulation: () => ({ error: "TEST connection lost" }) });
    expect(await resetSimulation("g1", lead)).toEqual({
      ok: false,
      error: "failed",
      message: "The simulation was NOT reset: TEST connection lost",
    });
  });
});
