/**
 * A. Never let two salespeople hold the same firm.
 * Enforced in the database: start_call takes a lock for the practice, then one conditional UPDATE on firm_status.
 */
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { db, must } from "@/lib/db";
import { makeWorld, together, type RpcResult, type World } from "./helpers";
import { ownerUpdate } from "../setup/owner";

let world: World;
beforeAll(async () => {
  world = await makeWorld();
});
afterAll(() => world.cleanup());

describe("A. two people press Call on the same firm", () => {
  /**
   * 50 rounds, 4 presses per round, all started together as 4 separate requests (PostgREST gives each
   * its own database connection). Why 50 x 4: one round passing proves little, because the loser may
   * simply have arrived late. In 200 presses the order of arrival is different almost every round, so a
   * gap between "check" and "reserve" would show up as two winners at least once.
   * One made-up firm is used for all rounds and released between rounds, so only 50 history rows stay behind.
   */
  it("exactly one of four gets the firm, 50 times in a row", async () => {
    const firm = await world.firm({ label: "Race" });
    const winnersPerRound: number[] = [];
    const otherErrors: string[] = [];
    for (let round = 0; round < 50; round++) {
      const results = await together(4, (i) => world.startCall(firm.id, `ZZAUDIT Person ${i}`));
      const won = results.filter((r) => !r.error);
      winnersPerRound.push(won.length);
      for (const r of results)
        if (r.error && !r.error.message.includes("firm_taken")) otherErrors.push(r.error.message);

      const open = must(
        await db()
          .from("sales_call")
          .select("id, actor")
          .eq("firm_id", firm.id)
          .is("ended_at", null),
      ) as { id: string; actor: string }[];
      expect(open).toHaveLength(1);
      expect((await world.status(firm.id)).reserved_by).toBe(open[0].actor);
      await world.release(firm.id);
    }
    expect(otherErrors).toEqual([]);
    expect(winnersPerRound).toEqual(Array(50).fill(1));
  }, 120_000);

  it("the reservation ends by itself after one hour, and the abandoned call is closed without a result", async () => {
    const firm = await world.firm({ label: "Abandoned" });
    const first = await world.startCall(firm.id, "ZZAUDIT Person A");
    expect(first.error).toBeNull();
    const held = await world.status(firm.id);
    const minutes = (new Date(held.reserved_until ?? 0).getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(58);
    expect(minutes).toBeLessThan(62);
    expect((await world.startCall(firm.id, "ZZAUDIT Person B")).error?.message).toContain(
      "firm_taken",
    );

    // The browser was closed: the hour passes (moved back by hand on our own made-up row).
    ownerUpdate(
      "firm_status",
      { reserved_until: new Date(Date.now() - 60_000).toISOString() },
      { firm_id: firm.id },
    );
    const second = await world.startCall(firm.id, "ZZAUDIT Person B");
    expect(second.error).toBeNull();

    const calls = must(
      await db().from("sales_call").select("id, actor, result, ended_at").eq("firm_id", firm.id),
    ) as { id: string; actor: string; result: string | null; ended_at: string | null }[];
    const old = calls.find((c) => c.id === first.data)!;
    // Closed as "not recorded": not one of the five results a person can choose.
    expect(old.result).toBe("not_recorded");
    expect(old.ended_at).not.toBeNull();
    const status = await world.status(firm.id);
    expect(status.status).toBe("new"); // no result was invented
    expect(status.notes_missing).toBe(true);
    expect(status.reserved_by).toBe("ZZAUDIT Person B");
    const closing = must(
      await db()
        .from("status_change")
        .select("event, from_status, to_status, actor")
        .eq("call_id", first.data as string)
        .eq("event", "call_closed_without_result"),
    ) as { from_status: string; to_status: string; actor: string }[];
    expect(closing).toHaveLength(1);
    expect(closing[0]).toMatchObject({
      from_status: "new",
      to_status: "new",
      actor: "ZZAUDIT Person A",
    });
    // The person who left can no longer save a result on the closed call.
    expect(
      (await world.saveResult(first.data as string, "ZZAUDIT Person A", "joined")).error?.message,
    ).toContain("result_already_saved");
  });

  it("only the person who started the call can save its result, and only once", async () => {
    const firm = await world.firm({ label: "Owner" });
    const call = await world.startCall(firm.id, "ZZAUDIT Person A");
    expect(
      (await world.saveResult(call.data as string, "ZZAUDIT Person B", "joined")).error?.message,
    ).toContain("not_your_call");
    expect(
      (await world.saveResult(call.data as string, "ZZAUDIT Person A", "no_answer")).error,
    ).toBeNull();
    expect(
      (await world.saveResult(call.data as string, "ZZAUDIT Person A", "joined")).error?.message,
    ).toContain("result_already_saved");
  });

  describe("pressing Call twice under one name", () => {
    let presses: RpcResult[] = [];
    let calls: { result: string | null }[] = [];
    let closedWithoutResult = 0;
    let notesMissing = false;
    beforeAll(async () => {
      const firm = await world.firm({ label: "Twice" });
      // A double click, a second tab, or two colleagues who both typed "Alex" on the welcome page.
      presses = [
        await world.startCall(firm.id, "ZZAUDIT Alex"),
        await world.startCall(firm.id, "ZZAUDIT Alex"),
      ];
      calls = must(await db().from("sales_call").select("result").eq("firm_id", firm.id)) as {
        result: string | null;
      }[];
      notesMissing = (await world.status(firm.id)).notes_missing;
      closedWithoutResult = (
        must(
          await db()
            .from("status_change")
            .select("id")
            .eq("firm_id", firm.id)
            .eq("event", "call_closed_without_result"),
        ) as unknown[]
      ).length;
    });

    it("the first press works", () => {
      expect(presses[0].error).toBeNull();
    });

    /**
     * WAS WEAK: a second press under the same actor was let in as if it were someone new: the first
     * call was closed as "not recorded" and the firm was flagged "notes missing", although nobody had
     * abandoned anything.
     * NOW (start_call): when the same actor already has the open call on the firm, that call's id is
     * returned. Two colleagues who both typed "Alex" are two actors (name plus person id, file J).
     */
    test("the second press gets the same call back", () => {
      expect(presses[1].error).toBeNull();
      expect(presses[1].data).toBe(presses[0].data);
    });
    test("does not open a second call or flag the firm as 'notes missing'", () => {
      expect(calls).toHaveLength(1);
      expect(calls[0].result).toBeNull();
      expect(closedWithoutResult).toBe(0);
      expect(notesMissing).toBe(false);
    });
  });
});
