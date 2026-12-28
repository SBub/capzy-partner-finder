import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Starting a call and saving its result, with the database replaced by a small stand-in: it answers each
 * table with the rows the test gives it and notes the arguments of each database function that is called.
 * What is checked is what the action decides: what it refuses before the database, what it sends, where it goes.
 */
type Answer = { data: unknown; error: { message: string; details?: string | null } | null };
const tables: Record<string, unknown> = {};
const functions: Record<string, Answer> = {};
const called: { name: string; args: Record<string, unknown> }[] = [];

function rows(table: string) {
  const answer: Answer = { data: tables[table] ?? null, error: null };
  const chain: Record<string, unknown> = {
    then: (resolve: (value: Answer) => unknown) => resolve(answer),
  };
  for (const method of ["select", "eq", "in", "order", "limit", "maybeSingle"])
    chain[method] = () => chain;
  return chain;
}

vi.mock("@/lib/db", () => ({
  db: () => ({
    from: (table: string) => rows(table),
    rpc: async (name: string, args: Record<string, unknown>) => {
      called.push({ name, args });
      return functions[name] ?? { data: null, error: null };
    },
  }),
  must: (result: Answer) => {
    if (result.error) throw new Error(result.error.message);
    return result.data;
  },
}));
vi.mock("@/lib/auth/server", () => ({
  requireActor: async () => ({
    name: "TEST Person #a1b2c3",
    displayName: "TEST Person",
    role: "salesperson",
  }),
}));
vi.mock("@/lib/analytics/server", () => ({ trackServer: async () => undefined }));
vi.mock("@/lib/playbook", () => ({
  ensureSeed: async () => undefined,
  currentScript: async () => ({ version: 4 }),
}));
vi.mock("@/lib/checks", () => ({ runChecks: async () => [] }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

const { recordResultAction, reportWrongAction, setRecordingAction, startCallAction } =
  await import("@/lib/actions/calls");

const FIRM = "11111111-1111-4111-8111-111111111111";
const SISTER = "22222222-2222-4222-8222-222222222222";
const NEXT = "33333333-3333-4333-8333-333333333333";
const CALL = "44444444-4444-4444-8444-444444444444";
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

beforeEach(() => {
  called.length = 0;
  for (const key of Object.keys(tables)) delete tables[key];
  for (const key of Object.keys(functions)) delete functions[key];
});

describe("pressing Call", () => {
  const start = (fields: Record<string, string>) => startCallAction({}, form(fields));

  it("refuses without the do-not-call tick, before the database is asked", async () => {
    expect(await start({ firmId: FIRM })).toEqual({
      error: "Tick the box to say the number was checked against TPS / CTPS.",
    });
    expect(called).toEqual([]);
  });

  it("refuses a firm id that is not one of ours", async () => {
    expect(await start({ firmId: "1 or 1=1", numberChecked: "on" })).toEqual({
      error: "This firm is no longer in the list.",
    });
    expect(called).toEqual([]);
  });

  it("starts the call in the person's name, on the script version in use, with recording not asked yet, and opens the call", async () => {
    functions.start_call = { data: CALL, error: null };
    await expect(start({ firmId: FIRM, numberChecked: "on" })).rejects.toThrow(
      `redirect:/calls/${CALL}`,
    );
    expect(called).toEqual([
      {
        name: "start_call",
        args: {
          p_firm_id: FIRM,
          p_actor: "TEST Person #a1b2c3",
          p_script_version: 4,
          p_number_checked: true,
          p_recording: "not_asked",
          p_is_simulated: true,
        },
      },
    ]);
  });

  it("explains a refusal about a sister company and links to it", async () => {
    functions.start_call = {
      data: null,
      error: { message: "practice_already_contacted", details: SISTER },
    };
    expect(await start({ firmId: FIRM, numberChecked: "on" })).toEqual({
      error:
        "Another company of this practice has already been contacted. Open that firm to see the result.",
      link: { href: `/firms/${SISTER}`, label: "Open that firm" },
    });
  });

  it("gives no link when the database names something that is not a firm id", async () => {
    functions.start_call = {
      data: null,
      error: { message: "practice_already_contacted", details: "javascript:alert(1)" },
    };
    expect((await start({ firmId: FIRM, numberChecked: "on" })).link).toBeUndefined();
  });

  it("names the person who holds the firm, read from the firm's status", async () => {
    functions.start_call = { data: null, error: { message: "firm_taken", details: FIRM } };
    tables.firm_status = {
      status: "new",
      reserved_by: "TEST Colleague #d4e5f6",
      reserved_until: new Date(Date.now() + 60_000).toISOString(),
      callback_owner: null,
    };
    expect(await start({ firmId: FIRM, numberChecked: "on" })).toEqual({
      error: "TEST Colleague is already calling this firm.",
    });
  });
});

describe("the recording answer", () => {
  it("is saved for the person who answers, and only agreed or refused", async () => {
    expect(await setRecordingAction(CALL, "agreed")).toEqual({ ok: true });
    expect(called).toEqual([
      {
        name: "set_recording",
        args: { p_call_id: CALL, p_actor: "TEST Person #a1b2c3", p_answer: "agreed" },
      },
    ]);
    expect(await setRecordingAction(CALL, "maybe" as "agreed")).toMatchObject({ ok: false });
    expect(await setRecordingAction("not-an-id", "agreed")).toEqual({
      ok: false,
      message: "This call was not found.",
    });
    expect(called).toHaveLength(1);
  });

  it("says why when the database refuses it", async () => {
    functions.set_recording = { data: null, error: { message: "recording_already_answered" } };
    expect(await setRecordingAction(CALL, "refused")).toEqual({
      ok: false,
      message: "The recording answer was already saved for this call and can't be changed.",
    });
  });
});

describe("saving the result of a call", () => {
  const save = (fields: Record<string, string>) =>
    recordResultAction({}, form({ callId: CALL, ...fields }));
  const recorded = (recording: string) => {
    tables.sales_call = {
      firm_id: FIRM,
      recording,
      started_at: new Date(Date.now() - 5 * 60_000).toISOString(),
      is_simulated: true,
    };
  };
  const inAList = () => {
    tables.group_member = [
      {
        group_id: "group-1",
        firm_id: FIRM,
        position: 1,
        firm_group: { city_key: "test city", is_demo: false, created_at: "2030-01-01T00:00:00Z" },
      },
      {
        group_id: "group-1",
        firm_id: NEXT,
        position: 2,
        firm_group: { city_key: "test city", is_demo: false, created_at: "2030-01-01T00:00:00Z" },
      },
    ];
    tables.firm_status = [];
  };

  it("refuses a result outside the five there are, and a call that does not exist", async () => {
    recorded("agreed");
    expect(await save({ result: "won" })).toEqual({ error: "Choose the result of the call." });
    expect(await save({})).toEqual({ error: "Choose the result of the call." });
    delete tables.sales_call;
    expect(await save({ result: "joined" })).toEqual({ error: "This call was not found." });
    expect(called).toEqual([]);
  });

  it("needs a date for a call back", async () => {
    recorded("agreed");
    expect(await save({ result: "call_back" })).toEqual({
      error: "Choose a date for the call back.",
    });
    expect(await save({ result: "call_back", callbackDate: "2001-01-01" })).toEqual({
      error: "The call back date is in the past.",
    });
    expect(called).toEqual([]);
  });

  it("needs the main doubt when the call was not recorded, except for No answer", async () => {
    recorded("refused");
    expect(await save({ result: "not_interested" })).toEqual({
      error: "No recording, so please choose the main doubt.",
    });
    expect(called).toEqual([]);
    await expect(save({ result: "no_answer" })).rejects.toThrow("redirect:");
    expect(called).toHaveLength(1);
  });

  it("saves the result with the call back moment, the main doubt and the typed notes, then opens the list", async () => {
    recorded("refused");
    inAList();
    await expect(
      save({
        result: "call_back",
        callbackDate: "2099-03-04",
        mainDoubt: "Is there a cost?",
        notes: "  Call after lunch  ",
        theirQuestions: "How fast?",
        then: "list",
      }),
    ).rejects.toThrow("redirect:/?city=test%20city");
    expect(called).toEqual([
      {
        name: "record_result",
        args: {
          p_call_id: CALL,
          p_actor: "TEST Person #a1b2c3",
          p_result: "call_back",
          p_callback_at: "2099-03-04T09:00:00.000Z",
          p_main_doubt: "Is there a cost?",
          p_not_interested_reason: null,
          p_notes: {
            text: "Call after lunch",
            their_questions: "How fast?",
            source: "salesperson_notes",
          },
        },
      },
    ]);
  });

  it("sends no date for other results and no notes when none were typed", async () => {
    recorded("agreed");
    await expect(save({ result: "joined", callbackDate: "2099-03-04" })).rejects.toThrow(
      "redirect:",
    );
    expect(called[0].args).toMatchObject({
      p_result: "joined",
      p_callback_at: null,
      p_main_doubt: null,
      p_notes: null,
    });
  });

  it("opens the next free firm of the list after Save and open next firm", async () => {
    recorded("agreed");
    inAList();
    await expect(save({ result: "joined", then: "next" })).rejects.toThrow(
      `redirect:/firms/${NEXT}`,
    );
  });

  it("says in plain words why the database refused, and does not move on", async () => {
    recorded("agreed");
    functions.record_result = { data: null, error: { message: "result_already_saved" } };
    expect(await save({ result: "joined" })).toEqual({
      error: "A result was already saved for this call. Nothing was changed.",
    });
  });
});

describe("reporting that something is wrong", () => {
  const report = (fields: Record<string, string>) => reportWrongAction({}, form(fields));

  it("accepts only the fixed labels, for a firm id of ours", async () => {
    expect(await report({ firmId: FIRM, label: "wrong_person" })).toEqual({
      ok: "Thank you, reported.",
    });
    expect(await report({ firmId: FIRM, label: "something else" })).toEqual({
      error: "That could not be reported.",
    });
    expect(await report({ firmId: "not-an-id", label: "wrong_person" })).toEqual({
      error: "That could not be reported.",
    });
  });
});
