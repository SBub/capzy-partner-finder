import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "../../../tests/setup/fake-db";
import { FACT } from "../facts";
import {
  FINANCE_RULE_TEXT,
  LIST_RULES_V1,
  LIST_RULES_V2,
  LIST_RULES_V3,
  LIST_RULES_V4,
  LARGER_FIRM_RULE_TEXT,
  PHONE_RULE_TEXT,
  SCRIPT_V1,
} from "./script-v1";

let database: FakeDb;
vi.mock("../db", async (original) => ({
  ...(await original<typeof import("../db")>()),
  db: () => database.client,
}));

/** The module remembers that it has seeded, so each test loads it afresh. */
const load = () => import("./index");
const OLD_WORDING = {
  ...SCRIPT_V1,
  steps: SCRIPT_V1.steps.map((s) =>
    s.id === "trust" ? { ...s, text: '"TEST older wording."', say: ["TEST older wording."] } : s,
  ),
};
const scriptRow = (version: number, content: unknown, approved_by: string) => ({
  version,
  content,
  approved_by,
  change_summary: null,
  approved_at: "2026-03-01T09:00:00Z",
});
const rpc = (corrected: boolean) => ({
  // What the database function does: add version 1 when the line has no version at all.
  seed_starting_script: (args: Record<string, unknown>) => {
    const rows = (database.tables.script_version ??= []);
    if (rows.length > 0) return false;
    rows.push({
      version: 1,
      content: args.p_content,
      change_summary: args.p_summary,
      approved_by: "starting version",
    });
    return true;
  },
  correct_starting_script: () => corrected,
  start_script_version_from_code: () => null,
});
const calls = () => database.rpcCalls.filter((c) => c.name !== "seed_starting_script");
const calledFunctions = () => calls().map((c) => c.name);

beforeEach(() => vi.resetModules());

describe("the starting versions", () => {
  it("are written into an empty database: four versions of the list rules and script version 1", async () => {
    database = fakeDb({}, rpc(true));
    await (await load()).ensureSeed();
    expect(
      database.tables.list_rules_version.map((r) => [r.version, r.settings, r.change_summary]),
    ).toEqual([
      [1, LIST_RULES_V1, expect.stringContaining("Starting rules")],
      [2, LIST_RULES_V2, PHONE_RULE_TEXT],
      [3, LIST_RULES_V3, FINANCE_RULE_TEXT],
      [4, LIST_RULES_V4, LARGER_FIRM_RULE_TEXT],
    ]);
    expect(database.tables.script_version).toHaveLength(1);
    expect(database.tables.script_version[0]).toMatchObject({
      version: 1,
      content: SCRIPT_V1,
      approved_by: "starting version",
    });
    expect(calledFunctions()).toEqual([]);
  });

  it("never touch a version that is already saved, however often they are asked for", async () => {
    const mine = { soloCount: 1 };
    database = fakeDb(
      {
        list_rules_version: [
          { version: 1, settings: mine, change_summary: "TEST", approved_by: "TEST Lead" },
        ],
        script_version: [scriptRow(1, SCRIPT_V1, "starting version")],
      },
      rpc(true),
    );
    const playbook = await load();
    await playbook.ensureSeed();
    await playbook.ensureSeed();
    expect(database.tables.list_rules_version.map((r) => r.version)).toEqual([1, 2, 3, 4]);
    expect(database.tables.list_rules_version[0]).toMatchObject({
      settings: mine,
      approved_by: "TEST Lead",
    });
    expect(database.tables.script_version).toHaveLength(1);
  });
});

describe("a correction of the starting script's wording in the code", () => {
  const seedWith = async (rows: Record<string, unknown>[], corrected = true) => {
    database = fakeDb({ script_version: rows }, rpc(corrected));
    await (await load()).ensureSeed();
  };

  it("does nothing when the stored wording is already the same, also with the keys saved in another order", async () => {
    await seedWith([scriptRow(1, SCRIPT_V1, "starting version")]);
    expect(calledFunctions()).toEqual([]);
    vi.resetModules();
    const reordered = {
      gatekeeper: SCRIPT_V1.gatekeeper,
      doubts: SCRIPT_V1.doubts,
      steps: SCRIPT_V1.steps.map((s) => ({ text: s.text, id: s.id })),
      whenIfSomeoneElseAnswers: "",
    };
    await seedWith([scriptRow(1, reordered, "starting version")]);
    expect(calledFunctions()).toEqual([]);
  });

  it("corrects the stored version in place while nobody has used it", async () => {
    await seedWith([scriptRow(1, OLD_WORDING, "starting version")], true);
    expect(calls()).toEqual([
      {
        name: "correct_starting_script",
        args: {
          p_version: 1,
          p_content: SCRIPT_V1,
          p_summary: expect.stringContaining("corrected before first use"),
        },
      },
    ]);
  });

  it("saves a new version marked as a code change once the stored one was used on a call", async () => {
    await seedWith([scriptRow(1, OLD_WORDING, "starting version")], false);
    expect(calledFunctions()).toEqual([
      "correct_starting_script",
      "start_script_version_from_code",
    ]);
    expect(calls()[1].args).toMatchObject({ p_base: 1, p_content: SCRIPT_V1 });
  });

  it("follows the newest version when that one came from the code too", async () => {
    await seedWith(
      [scriptRow(1, SCRIPT_V1, "starting version"), scriptRow(2, OLD_WORDING, "code change")],
      true,
    );
    expect(calls()[0]).toMatchObject({
      name: "correct_starting_script",
      args: { p_version: 2 },
    });
  });

  it("never touches a version a person approved, whatever the code says", async () => {
    await seedWith([
      scriptRow(1, SCRIPT_V1, "starting version"),
      scriptRow(2, OLD_WORDING, "TEST Lead #abc123"),
    ]);
    expect(calledFunctions()).toEqual([]);
    expect(database.tables.script_version[1].content).toBe(OLD_WORDING);
  });
});

describe("the script in use", () => {
  it("is the highest saved version, with who approved it and why", async () => {
    database = fakeDb(
      {
        script_version: [
          scriptRow(1, SCRIPT_V1, "starting version"),
          { ...scriptRow(3, OLD_WORDING, "TEST Lead #abc123"), change_summary: "TEST summary" },
          scriptRow(2, SCRIPT_V1, "TEST Lead #abc123"),
        ],
      },
      rpc(true),
    );
    expect(await (await load()).currentScript()).toEqual({
      version: 3,
      content: OLD_WORDING,
      changeSummary: "TEST summary",
      approvedBy: "TEST Lead #abc123",
      approvedAt: "2026-03-01T09:00:00Z",
    });
  });
});

describe("the call sheet of one firm", () => {
  const officers = (firm_id: string, name: string) => ({
    id: `fact-${firm_id}`,
    firm_id,
    key: FACT.chOfficers,
    status: "found",
    value: [{ name, role: "director" }],
    source_url: "https://example.test/officers",
    superseded_at: null,
    removed_at: null,
  });
  const firm = (id: string) => ({
    id,
    name: `TEST Made-up ${id}`,
    company_number: `TEST${id}`,
    legal_form: "ltd",
    size_label: "solo",
  });
  const office = (id: string, firm_id: string, address_key: string) => ({
    id,
    firm_id,
    address_key,
  });

  it("says so when the firm does not exist", async () => {
    database = fakeDb(
      { firm: [], script_version: [scriptRow(1, SCRIPT_V1, "starting version")] },
      rpc(true),
    );
    await expect((await load()).callSheet("made-up-firm")).rejects.toThrow("firm not found");
  });

  it("counts the other companies of the same practice: same address and a shared director, nothing less", async () => {
    database = fakeDb(
      {
        script_version: [scriptRow(4, SCRIPT_V1, "TEST Lead #abc123")],
        firm: ["a", "b", "c", "d"].map(firm),
        fact: [
          officers("a", "PLACEHOLDER, Ada"),
          officers("b", "PLACEHOLDER, Ada"),
          officers("c", "SAMPLE, Bea"),
          officers("d", "PLACEHOLDER, Ada"),
        ],
        firm_office: [
          office("o1", "a", "addr-1"),
          office("o2", "b", "addr-1"),
          office("o3", "c", "addr-1"),
          office("o4", "d", "addr-2"),
        ],
      },
      rpc(true),
    );
    const sheet = await (await load()).callSheet("a");
    expect(sheet.script.version).toBe(4);
    expect(sheet.askFor.map((a) => a.name)).toEqual(["PLACEHOLDER, Ada"]);
    expect(sheet.askForNote).toContain(
      "This practice has 1 other company at the same address with the same directors: one call covers them.",
    );
  });

  it("adds no such note for a firm alone at its address, or without a saved director", async () => {
    database = fakeDb(
      {
        script_version: [scriptRow(1, SCRIPT_V1, "starting version")],
        firm: ["a", "b"].map(firm),
        fact: [officers("b", "PLACEHOLDER, Ada")],
        firm_office: [office("o1", "a", "addr-1"), office("o2", "b", "addr-1")],
      },
      rpc(true),
    );
    const playbook = await load();
    expect((await playbook.callSheet("a")).askForNote).not.toContain("one call covers them");
    database.tables.firm_office.pop();
    database.tables.fact.push(officers("a", "PLACEHOLDER, Ada"));
    expect((await playbook.callSheet("a")).askForNote).not.toContain("one call covers them");
  });
});
