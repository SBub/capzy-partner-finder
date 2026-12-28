import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The route with the session, the search and the list replaced by made-up ones: what is checked is who
 * gets in, what a bad request gets back, and who may make the list.
 */
type Actor = { name: string; role: "salesperson" | "sales_lead" };
let actor: Actor | null;
let stepped: string[];
let listsMade: { cityKey: string; actor: string }[];
let searchFails: Error | null;
let listFails: Error | null;
let linesAsked: string[];
let linesLeft: number;
let linesFail: Error | null;
const RUN = {
  id: "0b0f4a52-1111-4222-8333-444455556666",
  cityKey: "zz-test-place",
  status: "done",
  progressText: "TEST done",
};

vi.mock("@/lib/auth/server", () => ({ actorOrNull: async () => actor }));
vi.mock("@/lib/search", () => ({
  runSearchStep: async (runId: string) => {
    if (searchFails) throw searchFails;
    stepped.push(runId);
    return RUN;
  },
}));
vi.mock("@/lib/opening-line", () => ({
  writeOpeningLinesStep: async (cityKey: string) => {
    linesAsked.push(cityKey);
    if (linesFail) throw linesFail;
    return { written: 2, left: linesLeft, costUsd: 0 };
  },
}));
vi.mock("@/lib/actions/first-group", () => ({
  ensureFirstGroup: async (cityKey: string, actorName: string) => {
    if (listFails) throw listFails;
    listsMade.push({ cityKey, actor: actorName });
  },
}));

const post = async (body: unknown) => {
  const { POST } = await import("./route");
  const response = await POST(
    new Request("http://localhost/api/search/step", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
  return { status: response.status, body: await response.json() };
};

beforeEach(() => {
  actor = { name: "TEST Lead #abc123", role: "sales_lead" };
  stepped = [];
  listsMade = [];
  searchFails = null;
  listFails = null;
  linesAsked = [];
  linesLeft = 0;
  linesFail = null;
});

describe("one step of the search, asked for by the page", () => {
  it("is refused for a visitor who is not signed in, and nothing runs", async () => {
    actor = null;
    expect(await post({ runId: RUN.id })).toEqual({
      status: 401,
      body: { error: "Please sign in again." },
    });
    expect(stepped).toEqual([]);
  });

  it.each([
    ["no id", {}],
    ["an id that is not an id", { runId: "1; drop table firm" }],
    ["a number", { runId: 7 }],
    ["a body that is not JSON", "not json"],
  ])("is refused with %s, and nothing runs", async (_what, body) => {
    expect(await post(body)).toEqual({ status: 400, body: { error: "Unknown search." } });
    expect(stepped).toEqual([]);
  });

  it("runs the step and, for a sales lead on a finished search, makes the first list under their name", async () => {
    expect(await post({ runId: RUN.id })).toEqual({
      status: 200,
      body: { run: RUN, listError: null, openingLinesLeft: 0 },
    });
    expect(stepped).toEqual([RUN.id]);
    expect(listsMade).toEqual([{ cityKey: "zz-test-place", actor: "TEST Lead #abc123" }]);
  });

  it("runs the step for a salesperson too, and makes no list", async () => {
    actor = { name: "TEST Person #abc123", role: "salesperson" };
    expect(await post({ runId: RUN.id })).toEqual({
      status: 200,
      body: { run: RUN, listError: null, openingLinesLeft: 0 },
    });
    expect(stepped).toEqual([RUN.id]);
    expect(listsMade).toEqual([]);
  });

  it("still answers with the search when the list could not be made, and says why", async () => {
    listFails = new Error("TEST no firms to choose from");
    expect(await post({ runId: RUN.id })).toEqual({
      status: 200,
      body: { run: RUN, listError: "TEST no firms to choose from", openingLinesLeft: 0 },
    });
  });

  it("writes opening lines for the finished search's city and says how many firms are left", async () => {
    linesLeft = 7;
    actor = { name: "TEST Person #abc123", role: "salesperson" };
    expect((await post({ runId: RUN.id })).body).toEqual({
      run: RUN,
      listError: null,
      openingLinesLeft: 7,
    });
    expect(linesAsked).toEqual(["zz-test-place"]);
  });

  it("still answers with the search when the opening lines could not be written", async () => {
    linesFail = new Error("TEST the model service is down");
    expect(await post({ runId: RUN.id })).toEqual({
      status: 200,
      body: { run: RUN, listError: null, openingLinesLeft: 0 },
    });
  });

  it("answers with the reason when the step itself fails", async () => {
    searchFails = new Error("TEST search run not found");
    expect(await post({ runId: RUN.id })).toEqual({
      status: 500,
      body: { error: "TEST search run not found" },
    });
    expect(listsMade).toEqual([]);
  });
});
