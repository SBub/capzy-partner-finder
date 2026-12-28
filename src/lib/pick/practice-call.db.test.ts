/**
 * "One practice, one call" in the database. All firms here are made up (company numbers start with TEST).
 * Rows in the permanent tables (calls, status history, profile snapshot, do-not-contact list) cannot be
 * deleted by the app, by design; the ones made here are removed after the run by scripts/test-purge.sh.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, must } from "../db";
import { currentScript, ensureSeed } from "../playbook";
import { refreshPracticeKeys } from "./index";
import { testWorld } from "./test-db";
import { ownerUpdate } from "../../../tests/setup/owner";

const world = testWorld();
let scriptVersion = 1;
let place = 0;

beforeAll(async () => {
  await ensureSeed();
  scriptVersion = (await currentScript()).version;
});
// Calls cannot be deleted as the app, and a called firm cannot be deleted either: both are removed
// after the run by the database owner (scripts/test-purge.sh). cleanup() removes what it may.
afterAll(async () => {
  await world.cleanup();
});

const startCall = (firmId: string, actor: string, simulated = true) =>
  db().rpc("start_call", {
    p_firm_id: firmId,
    p_actor: actor,
    p_script_version: scriptVersion,
    p_number_checked: true,
    p_recording: "agreed",
    p_is_simulated: simulated,
  });
const saveResult = async (
  callId: string,
  actor: string,
  result: string,
  callbackAt: string | null = null,
) =>
  must(
    await db().rpc("record_result", {
      p_call_id: callId,
      p_actor: actor,
      p_result: result,
      p_callback_at: callbackAt,
    }),
  );

/** A made-up firm at a made-up address with the given directors. */
async function firmAt(address: string, ...directors: string[]): Promise<string> {
  const id = await world.firm({ size: "solo" });
  must(
    await db().from("firm_office").insert({
      firm_id: id,
      postcode: "ZZ99 9ZZ",
      address_key: address,
      source: "companies_house",
    }),
  );
  if (directors.length > 0)
    await world.fact(
      id,
      "ch.officers",
      directors.map((name) => ({ name, role: "director" })),
    );
  return id;
}
/** Two sister companies and one unrelated firm at the same made-up address. */
async function sisters(): Promise<{ a: string; b: string; neighbour: string }> {
  const address = `zz made-up court ${world.cityKey} ${++place}`;
  const a = await firmAt(address, "PLACEHOLDER, Ada");
  const b = await firmAt(address, "PLACEHOLDER, Ada", "SAMPLE, Bo");
  const neighbour = await firmAt(address, "OTHER, Cy");
  await refreshPracticeKeys();
  return { a, b, neighbour };
}
const keyOf = async (id: string) =>
  (
    must(await db().from("firm").select("practice_key").eq("id", id).single()) as {
      practice_key: string | null;
    }
  ).practice_key;
const speaksFor = async (id: string) =>
  (
    must(await db().rpc("practice_status", { p_firm_id: id })) as {
      asked_firm_id: string;
      firm_id: string;
      status: string;
      changed_at: string | null;
      reserved_by: string | null;
      practice_size: number;
    }[]
  )[0];

describe("practice keys", () => {
  it("gives sisters one key, leaves a firm alone without one, and changes nothing on a second run", async () => {
    const { a, b, neighbour } = await sisters();
    const smallest = [a, b].sort()[0];
    expect(await keyOf(a)).toBe(smallest);
    expect(await keyOf(b)).toBe(smallest);
    expect(await keyOf(neighbour)).toBeNull();
    expect((await refreshPracticeKeys()).changed).toBe(0);
    expect(await keyOf(a)).toBe(smallest);

    // A possible duplicate does not share call state; a link a person confirmed does.
    const [x, y] = [neighbour, await world.firm({ size: "solo" })].sort();
    must(
      await db()
        .from("firm_link")
        .insert({ firm_a: x, firm_b: y, matched_on: ["name"], state: "possible" }),
    );
    await refreshPracticeKeys();
    expect(await keyOf(y)).toBeNull();
    must(
      await db()
        .from("firm_link")
        .update({ state: "same", decided_by: "tester", decided_at: new Date().toISOString() })
        .eq("firm_a", x)
        .eq("firm_b", y),
    );
    await refreshPracticeKeys();
    expect([await keyOf(x), await keyOf(y)]).toEqual([x, x]);

    // A split: the shared director leaves, and each firm answers for itself again.
    must(
      await db()
        .from("fact")
        .update({ value: [{ name: "SAMPLE, Bo", role: "director" }] })
        .eq("firm_id", b)
        .eq("key", "ch.officers"),
    );
    expect((await refreshPracticeKeys()).changed).toBe(2);
    expect([await keyOf(a), await keyOf(b)]).toEqual([null, null]);
  }, 30000);
});

describe("one practice, one call", () => {
  it("two people press Call on two sisters at the same moment: exactly one gets through", async () => {
    for (let round = 0; round < 3; round++) {
      const { a, b } = await sisters();
      const results = await Promise.all([
        startCall(a, "TEST Person A"),
        startCall(b, "TEST Person B"),
      ]);
      const won = results.filter((r) => !r.error);
      const lost = results.filter((r) => r.error);
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expect(lost[0].error?.message).toContain("firm_taken");
      // The error names the sister that is being called, so the screen can link to it.
      const winner = results[0].error ? b : a;
      expect(lost[0].error?.details).toBe(winner);
      const open = must(
        await db().from("sales_call").select("firm_id").in("firm_id", [a, b]).is("ended_at", null),
      ) as { firm_id: string }[];
      expect(open.map((o) => o.firm_id)).toEqual([winner]);
      const view = await speaksFor(winner === a ? b : a);
      expect(view).toMatchObject({
        firm_id: winner,
        status: "new",
        reserved_by: winner === a ? "TEST Person A" : "TEST Person B",
        practice_size: 2,
      });
    }
  }, 30000);

  it("does not block an unrelated firm at the same address", async () => {
    const { a, neighbour } = await sisters();
    expect((await startCall(a, "TEST Person A")).error).toBeNull();
    expect((await startCall(neighbour, "TEST Person B")).error).toBeNull();
    expect(await speaksFor(neighbour)).toMatchObject({ firm_id: neighbour, practice_size: 1 });
  }, 30000);

  it("no answer on one sister blocks the other for the rest of the day", async () => {
    const { a, b, neighbour } = await sisters();
    const call = must(await startCall(a, "TEST Person A")) as string;
    await saveResult(call, "TEST Person A", "no_answer");
    const again = await startCall(b, "TEST Person B");
    expect(again.error?.message).toContain("called_today");
    expect(again.error?.details).toBe(a);
    expect((await startCall(neighbour, "TEST Person B")).error).toBeNull();
    // The history stays on the firm that was called.
    const history = must(
      await db().from("status_change").select("firm_id").in("firm_id", [a, b]),
    ) as { firm_id: string }[];
    expect(history.every((h) => h.firm_id === a)).toBe(true);
    expect(await speaksFor(b)).toMatchObject({
      asked_firm_id: b,
      firm_id: a,
      status: "no_answer",
      reserved_by: null,
    });
  }, 30000);

  it("do not contact on one sister blocks the other for good", async () => {
    const { a, b, neighbour } = await sisters();
    // A real call: only a real "do not contact" writes the permanent record.
    const call = must(await startCall(a, "TEST Person A", false)) as string;
    await saveResult(call, "TEST Person A", "do_not_contact");
    expect((await startCall(b, "TEST Person B")).error?.message).toContain("do_not_contact");
    expect(must(await db().rpc("practice_is_do_not_contact", { p_firm_id: b })) as boolean).toBe(
      true,
    );
    expect(
      must(await db().rpc("practice_is_do_not_contact", { p_firm_id: neighbour })) as boolean,
    ).toBe(false);
    expect(await speaksFor(b)).toMatchObject({ firm_id: a, status: "do_not_contact" });
    expect((await startCall(neighbour, "TEST Person B")).error).toBeNull();
  }, 30000);

  it("an end result or a call back on one sister sends the caller to that sister", async () => {
    for (const result of ["not_interested", "joined", "call_back"]) {
      const { a, b } = await sisters();
      const call = must(await startCall(a, "TEST Person A")) as string;
      await saveResult(
        call,
        "TEST Person A",
        result,
        result === "call_back" ? new Date(Date.now() + 7 * 86400000).toISOString() : null,
      );
      const other = await startCall(b, "TEST Person B");
      expect(other.error?.message).toContain("practice_already_contacted");
      expect(other.error?.details).toBe(a);
      expect(other.error?.hint).toBe(result);
      // Nothing was written for the sister.
      expect(must(await db().from("sales_call").select("id").eq("firm_id", b))).toHaveLength(0);
    }
  }, 30000);

  it("a call left open on a sister is closed as not recorded once its hour is over, on its own history", async () => {
    const { a, b } = await sisters();
    const left = must(await startCall(a, "TEST Person A")) as string;
    expect((await startCall(b, "TEST Person B")).error?.message).toContain("firm_taken");
    ownerUpdate(
      "firm_status",
      { reserved_until: new Date(Date.now() - 60000).toISOString() },
      { firm_id: a },
    );
    expect((await startCall(b, "TEST Person B")).error).toBeNull();
    const old = must(await db().from("sales_call").select("result").eq("id", left).single()) as {
      result: string;
    };
    expect(old.result).toBe("not_recorded");
    const closed = must(
      await db()
        .from("status_change")
        .select("firm_id, event")
        .eq("call_id", left)
        .eq("event", "call_closed_without_result"),
    ) as { firm_id: string }[];
    expect(closed.map((c) => c.firm_id)).toEqual([a]);
    expect(
      (
        must(await db().from("firm_status").select("notes_missing").eq("firm_id", a).single()) as {
          notes_missing: boolean;
        }
      ).notes_missing,
    ).toBe(true);
  }, 30000);
});
