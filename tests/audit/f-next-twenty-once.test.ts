/**
 * F. Never create the same list of 20 twice, and never put one firm in two lists.
 *
 * Enforced in the database by create_group: one lock for all group creation, a unique index on
 * (city, number, demo), and a check of every member inside the same transaction.
 * These tests call create_group directly with made-up firms and made-up city keys. They do not run the
 * app's picker (pickGroupWith), because that rewrites the practice key of every firm in the database.
 * What the picker adds on top was read, not run here: it returns the existing group when one exists
 * (src/lib/pick/index.ts findGroup) and returns "theirs" when the database answers "already exists".
 */
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { db, must } from "@/lib/db";
import { makeWorld, together, type RpcResult, type World } from "./helpers";
import { ownerDelete, ownerInsert } from "../setup/owner";

let world: World;
let rulesVersion: number;
beforeAll(async () => {
  world = await makeWorld();
  rulesVersion = (
    must(
      await db()
        .from("list_rules_version")
        .select("version")
        .order("version", { ascending: false })
        .limit(1)
        .single(),
    ) as { version: number }
  ).version;
});
afterAll(() => world.cleanup());

const createGroup = async (
  city: string,
  seq: number,
  firmIds: string[],
  actor = "ZZAUDIT Person A",
) =>
  (await db().rpc("create_group", {
    p_city_key: city,
    p_seq: seq,
    p_rules_version: rulesVersion,
    p_actor: actor,
    p_note: null,
    p_members: firmIds.map((firm_id, i) => ({
      firm_id,
      position: i + 1,
      slot: "solo",
      reason: "made-up",
    })),
  })) as RpcResult;
const groupsOf = async (city: string) =>
  must(await db().from("firm_group").select("id, seq").eq("city_key", city)) as {
    id: string;
    seq: number;
  }[];
const dropGroups = async (city: string) => ownerDelete("firm_group", { city_key: city });

describe("F. Next 20 pressed twice, or by two people", () => {
  /**
   * 25 rounds, 4 presses per round started together as separate requests, each round on a new made-up
   * city. Why 25 x 4: every press sees "no group yet" unless the lock or the unique index stops it, so
   * a missing guard would give two groups in nearly every round; 100 presses are plenty to see it.
   */
  it("four presses for the same city and number give one group, 25 times in a row", async () => {
    const firms = [await world.firm({ label: "Group" }), await world.firm({ label: "Group" })];
    const perRound: number[] = [];
    const errors = new Set<string>();
    for (let round = 0; round < 25; round++) {
      const city = `${world.cityKey}-same-${round}`;
      const results = await together(4, (i) =>
        createGroup(
          city,
          1,
          firms.map((f) => f.id),
          `ZZAUDIT Person ${i}`,
        ),
      );
      for (const r of results) if (r.error) errors.add(r.error.code ?? r.error.message);
      const groups = await groupsOf(city);
      perRound.push(groups.length);
      const members = must(
        await db()
          .from("group_member")
          .select("firm_id")
          .in(
            "group_id",
            groups.map((g) => g.id),
          ),
      ) as unknown[];
      expect(members).toHaveLength(2);
      await dropGroups(city);
    }
    expect(perRound).toEqual(Array(25).fill(1));
    // The losers are told "already exists" (code 23505), which the app turns into "return the existing group".
    expect([...errors]).toEqual(["23505"]);
  }, 120_000);

  /**
   * 25 rounds, two cities pressed at the same moment, both lists containing the same firm.
   * Why: the two inserts share no row, so only the one lock for all group creation keeps the firm in
   * one list. Without it both would pass the "already in a group" check in most rounds.
   */
  it("two cities pressed at once cannot both take the same firm, 25 times in a row", async () => {
    const shared = await world.firm({ label: "Shared" });
    const winners: number[] = [];
    for (let round = 0; round < 25; round++) {
      const cities = [`${world.cityKey}-a-${round}`, `${world.cityKey}-b-${round}`];
      const results = await together(2, (i) => createGroup(cities[i], 1, [shared.id]));
      winners.push(results.filter((r) => !r.error).length);
      expect(results.find((r) => r.error)?.error?.message).toContain("member_not_allowed");
      const memberships = must(
        await db().from("group_member").select("group_id").eq("firm_id", shared.id),
      ) as unknown[];
      expect(memberships).toHaveLength(1);
      await dropGroups(cities[0]);
      await dropGroups(cities[1]);
    }
    expect(winners).toEqual(Array(25).fill(1));
  }, 120_000);

  it("group numbers cannot skip, and a firm already listed, already contacted or 'do not contact' is refused", async () => {
    const city = `${world.cityKey}-rules`;
    const [a, b, c] = [
      await world.firm({ label: "Rules" }),
      await world.firm({ label: "Rules" }),
      await world.firm({ label: "Rules" }),
    ];
    expect((await createGroup(city, 2, [a.id])).error?.message).toContain("unexpected_seq");
    expect((await createGroup(city, 1, [a.id])).error).toBeNull();
    expect((await createGroup(city, 2, [a.id])).error?.message).toContain("member_not_allowed");
    const call = await world.startCall(b.id, "ZZAUDIT Person A");
    must(
      await world.saveResult(call.data as string, "ZZAUDIT Person A", "not_interested", {
        p_not_interested_reason: "other",
      }),
    );
    expect((await createGroup(city, 2, [b.id])).error?.message).toContain("member_not_allowed");
    expect(await groupsOf(city)).toHaveLength(1); // the refused groups left nothing behind
    expect((await createGroup(city, 2, [c.id])).error).toBeNull();
  });

  it("a list that exists is never changed by creating the next one", async () => {
    const city = `${world.cityKey}-keep`;
    const [a, b] = [await world.firm({ label: "Keep" }), await world.firm({ label: "Keep" })];
    must(await createGroup(city, 1, [a.id]));
    const before = must(
      await db()
        .from("group_member")
        .select("group_id, firm_id, position, slot, reason")
        .eq("firm_id", a.id),
    );
    must(await createGroup(city, 2, [b.id]));
    expect(
      must(
        await db()
          .from("group_member")
          .select("group_id, firm_id, position, slot, reason")
          .eq("firm_id", a.id),
      ),
    ).toEqual(before);
  });
});

describe("F. what only the function checks, not the table", () => {
  /**
   * WAS WEAK (closed by 20261228238000): "one firm, one list" was checked inside create_group only. The table group_member has no rule
   * of its own (it cannot have a plain unique index, because demo lists may repeat firms), so any other
   * write path (a script, a fix by hand, a future feature) can put a firm in a second list.
   * Fix (SQL): add `is_demo boolean` to group_member (filled from the group) and
   * `create unique index on group_member (firm_id) where not is_demo`.
   */
  let second: { error: unknown };
  beforeAll(async () => {
    const firm = await world.firm({ label: "Two Lists" });
    must(await createGroup(`${world.cityKey}-one`, 1, [firm.id]));
    const other = ownerInsert<{ id: string }>("firm_group", {
      city_key: `${world.cityKey}-two`,
      seq: 1,
      rules_version: rulesVersion,
      is_demo: false,
      created_by: "ZZAUDIT Person A",
    })[0];
    second = await db()
      .from("group_member")
      .insert({
        group_id: other.id,
        firm_id: firm.id,
        position: 1,
        slot: "solo",
        reason: "made-up",
      })
      .select();
  });
  test("a direct insert cannot put a firm into a second list", () => {
    expect(second.error).not.toBeNull();
  });

  /**
   * WAS WEAK (closed by 20261228238000): create_group looked at each firm alone. That two sister companies of one practice do not
   * both get a place is decided in TypeScript (src/lib/pick/rules.ts). The database accepts both.
   * Fix (SQL): in create_group, also refuse a member when another firm with the same practice_key is
   * in a non-demo group or in the same member list.
   */
  let sisters: RpcResult;
  beforeAll(async () => {
    const [a, b] = await world.sisters();
    sisters = await createGroup(`${world.cityKey}-sisters`, 1, [a.id, b.id]);
  });
  test("two sister companies of one practice cannot both be put in a list", () => {
    expect(sisters.error?.message).toContain("member_not_allowed");
  });
});
