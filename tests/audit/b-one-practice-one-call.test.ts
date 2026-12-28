/**
 * B. One practice, one call. Companies at the same address with a shared director are one practice:
 * a call in progress, "no answer today", "do not contact" and an existing result on one of them
 * must apply to all of them.
 *
 * How it is enforced: the database works out which firms belong together at the moment of every
 * decision (practice_firms: same office address and a shared active officer or owner, or a link a
 * person confirmed), with the same rule as src/lib/pick/practice.ts. firm.practice_key, which the app
 * saves, still joins firms that carry the same key, but nothing depends on it being there.
 * tests/audit/practice-rule-agreement.test.ts checks that the two rules agree.
 *
 * These tests never call refreshPracticeKeys (it rewrites the key of every firm in the database).
 * The made-up sisters carry real evidence (same address, same director), so if someone else runs it
 * meanwhile it works out the same key for the keyed pairs.
 */
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { db, must } from "@/lib/db";
import { makeWorld, together, type RpcResult, type World } from "./helpers";

let world: World;
beforeAll(async () => {
  world = await makeWorld();
});
afterAll(() => world.cleanup());

type PracticeRow = {
  asked_firm_id: string;
  firm_id: string;
  status: string;
  reserved_by: string | null;
  practice_size: number;
};
const practiceStatus = async (firmId: string) =>
  (must(await db().rpc("practice_status", { p_firm_id: firmId })) as PracticeRow[])[0];

describe("B. sisters that carry the same practice key", () => {
  /**
   * 50 rounds, 4 presses per round started together: two people on sister one, two on sister two.
   * Why: the two sisters have no row in common, so the only thing between two callers is the lock
   * start_call takes on the practice key. If that lock were missing or keyed per firm, presses on
   * different sisters would both pass in most rounds; 50 rounds leave no room for luck.
   */
  it("presses on both sisters at once: exactly one call for the practice, 50 times in a row", async () => {
    const [a, b] = await world.sisters();
    const winners: number[] = [];
    const unexpected: string[] = [];
    for (let round = 0; round < 50; round++) {
      const results = await together(4, (i) =>
        world.startCall(i % 2 === 0 ? a.id : b.id, `ZZAUDIT Person ${i}`),
      );
      winners.push(results.filter((r) => !r.error).length);
      for (const r of results)
        if (r.error && !r.error.message.includes("firm_taken")) unexpected.push(r.error.message);
      const open = must(
        await db().from("sales_call").select("id").in("firm_id", [a.id, b.id]).is("ended_at", null),
      ) as unknown[];
      expect(open).toHaveLength(1);
      await world.release(a.id);
      await world.release(b.id);
    }
    expect(unexpected).toEqual([]);
    expect(winners).toEqual(Array(50).fill(1));
  }, 120_000);

  it("'no answer' on one sister today blocks the other today", async () => {
    const [a, b] = await world.sisters();
    const call = await world.startCall(a.id, "ZZAUDIT Person A");
    expect(
      (await world.saveResult(call.data as string, "ZZAUDIT Person A", "no_answer")).error,
    ).toBeNull();
    const pressed = await world.startCall(b.id, "ZZAUDIT Person B");
    expect(pressed.error?.message).toContain("called_today");
    expect(pressed.error?.details).toBe(a.id);
  });

  it("a result on one sister blocks the other, and the screen state of the sister is the practice's", async () => {
    const [a, b] = await world.sisters();
    const call = await world.startCall(a.id, "ZZAUDIT Person A");
    expect(
      (await world.saveResult(call.data as string, "ZZAUDIT Person A", "joined")).error,
    ).toBeNull();
    const pressed = await world.startCall(b.id, "ZZAUDIT Person B");
    expect(pressed.error?.message).toContain("practice_already_contacted");
    // What the firm page of sister two reads before anyone presses Call.
    expect(await practiceStatus(b.id)).toMatchObject({
      asked_firm_id: b.id,
      firm_id: a.id,
      status: "joined",
      practice_size: 2,
    });
    // The sister's own row still says "new": only the practice view knows better.
    expect((await world.status(b.id)).status).toBe("new");
  });

  it("'do not contact' on one sister blocks the other", async () => {
    const [a, b] = await world.sisters();
    const call = await world.startCall(a.id, "ZZAUDIT Person A");
    expect(
      (await world.saveResult(call.data as string, "ZZAUDIT Person A", "do_not_contact")).error,
    ).toBeNull();
    // Refused either as "do_not_contact" (a permanent record exists) or as "practice_already_contacted" (status only).
    expect((await world.startCall(b.id, "ZZAUDIT Person B")).error?.message).toMatch(
      /do_not_contact|practice_already_contacted/,
    );
    expect((await practiceStatus(b.id)).status).toBe("do_not_contact");
  });

  it("a call in progress on one sister shows as 'held' for the other", async () => {
    const [a, b] = await world.sisters();
    expect((await world.startCall(a.id, "ZZAUDIT Person A")).error).toBeNull();
    expect(await practiceStatus(b.id)).toMatchObject({
      reserved_by: "ZZAUDIT Person A",
      practice_size: 2,
    });
  });
});

describe("B. sisters whose practice key is not saved yet", () => {
  /**
   * WAS BROKEN when the key was stale, now enforced by the database (migration 20261228233000). Reproduction: two companies with the same office address and
   * the same director, as a search saves them, but firm.practice_key still empty (a sister found by a
   * later search, before the search reached its last step or before a list was picked; or a search
   * that stopped half-way). Person A presses Call on the first, person B on the second: both get a call.
   * For a salesperson: the same accountant is phoned twice within minutes by two colleagues.
   * The fix: start_call works the practice out itself from firm_office.address_key and the people in
   * ch.officers / ch.owners, and locks on the smallest firm id of that practice.
   */
  describe("both sisters without a key", () => {
    let first: RpcResult;
    let second: RpcResult;
    beforeAll(async () => {
      const [a, b] = await world.sisters({ keyed: false });
      first = await world.startCall(a.id, "ZZAUDIT Person A");
      second = await world.startCall(b.id, "ZZAUDIT Person B");
    });
    it("the first press works", () => expect(first.error).toBeNull());
    test("the press on the second sister is refused", () => {
      expect(second.error?.message).toContain("firm_taken");
    });
  });

  describe("after 'no answer' and after 'do not contact' on a sister without a key", () => {
    let afterNoAnswer: RpcResult;
    let afterDoNotContact: RpcResult;
    beforeAll(async () => {
      const [a, b] = await world.sisters({ keyed: false });
      const one = await world.startCall(a.id, "ZZAUDIT Person A");
      await world.saveResult(one.data as string, "ZZAUDIT Person A", "no_answer");
      afterNoAnswer = await world.startCall(b.id, "ZZAUDIT Person B");

      const [c, d] = await world.sisters({ keyed: false });
      const two = await world.startCall(c.id, "ZZAUDIT Person A");
      await world.saveResult(two.data as string, "ZZAUDIT Person A", "do_not_contact");
      afterDoNotContact = await world.startCall(d.id, "ZZAUDIT Person B");
    });
    test("the other sister cannot be called on the same day", () => {
      expect(afterNoAnswer.error?.message).toContain("called_today");
    });
    test("the other sister cannot be called after 'do not contact'", () => {
      expect(afterDoNotContact.error).not.toBeNull();
    });
  });

  describe("a third company joins a practice that already has a key", () => {
    let third: RpcResult;
    beforeAll(async () => {
      const [a, b] = await world.sisters();
      // Found by a later search: same address and director as the two above, no key yet.
      const c = await world.firm({ label: "Sister Three" });
      const office = must(
        await db().from("firm_office").select("postcode, address_key").eq("firm_id", a.id).single(),
      ) as { postcode: string; address_key: string };
      must(
        await db()
          .from("firm_office")
          .insert({ firm_id: c.id, ...office, source: "companies_house" }),
      );
      const officers = must(
        await db()
          .from("fact")
          .select("value")
          .eq("firm_id", a.id)
          .eq("key", "ch.officers")
          .single(),
      ) as { value: unknown };
      must(
        await db().from("fact").insert({
          firm_id: c.id,
          key: "ch.officers",
          status: "found",
          value: officers.value,
          source: "companies_house",
          source_url: "https://registry.example/made-up",
          fetched_at: new Date().toISOString(),
        }),
      );
      await world.startCall(b.id, "ZZAUDIT Person A");
      third = await world.startCall(c.id, "ZZAUDIT Person B");
    });
    test("it cannot be called while a sister is being called", () => {
      expect(third.error?.message).toContain("firm_taken");
    });
  });
});
