/**
 * D. Never lose or rewrite the four day-one records: the firm's profile at first contact, every
 * status change, the script version used in the call, and the call result with its start and end time.
 *
 * All attempts are made as the role the app itself uses (service role), which is not stopped by
 * row-level security: only a trigger or a missing privilege can stop it.
 */
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { db, must } from "@/lib/db";
import { HAS_PSQL, inRolledBackSession, makeWorld, tagged, type World } from "./helpers";
import { NO_RIGHT, ownerRefusal } from "../setup/owner";

let world: World;
let firmId: string;
let callId: string;

beforeAll(async () => {
  world = await makeWorld();
  const firm = await world.firm({ label: "Day One" });
  firmId = firm.id;
  const call = await world.startCall(firmId, "ZZAUDIT Person A");
  callId = call.data as string;
  must(
    await world.saveResult(callId, "ZZAUDIT Person A", "call_back", {
      p_callback_at: new Date(Date.now() + 86_400_000).toISOString(),
    }),
  );
});
afterAll(() => world.cleanup());

describe("D. status changes and the profile at first contact (protected by triggers)", () => {
  it("a status change cannot be edited or deleted", async () => {
    expect(
      (
        await db()
          .from("status_change")
          .update({ actor: "ZZAUDIT Someone Else" })
          .eq("firm_id", firmId)
          .select()
      ).error?.message,
    ).toMatch(NO_RIGHT);
    expect(
      (await db().from("status_change").delete().eq("firm_id", firmId).select()).error?.message,
    ).toMatch(NO_RIGHT);
    expect(
      ownerRefusal(`update public.status_change set actor = 'x' where firm_id = '${firmId}'`),
    ).toContain("permanent");
    expect(ownerRefusal(`delete from public.status_change where firm_id = '${firmId}'`)).toContain(
      "permanent",
    );
    const rows = must(
      await db().from("status_change").select("event, actor").eq("firm_id", firmId).order("at"),
    ) as { event: string; actor: string }[];
    expect(rows).toEqual([
      { event: "call_started", actor: "ZZAUDIT Person A" },
      { event: "result_saved", actor: "ZZAUDIT Person A" },
    ]);
  });

  it("the profile at first contact cannot be edited or deleted, and a later call does not replace it", async () => {
    const before = must(
      await db()
        .from("firm_profile_snapshot")
        .select("snapshot, taken_at")
        .eq("firm_id", firmId)
        .single(),
    );
    expect(
      (
        await db()
          .from("firm_profile_snapshot")
          .update({ snapshot: {} })
          .eq("firm_id", firmId)
          .select()
      ).error?.message,
    ).toMatch(NO_RIGHT);
    expect(
      (await db().from("firm_profile_snapshot").delete().eq("firm_id", firmId).select()).error
        ?.message,
    ).toMatch(NO_RIGHT);
    expect(
      ownerRefusal(`delete from public.firm_profile_snapshot where firm_id = '${firmId}'`),
    ).toContain("permanent");
    must(
      await db()
        .from("firm")
        .update({ name: "Audit Test Day One Renamed", size_label: "small_team" })
        .eq("id", firmId),
    );
    expect((await world.startCall(firmId, "ZZAUDIT Person A")).error).toBeNull(); // the call back, by its owner
    expect(
      must(
        await db()
          .from("firm_profile_snapshot")
          .select("snapshot, taken_at")
          .eq("firm_id", firmId)
          .single(),
      ),
    ).toEqual(before);
  });

  it("the profile holds what the brief asks for: the firm, its facts, and its place in the list", async () => {
    const row = must(
      await db().from("firm_profile_snapshot").select("snapshot").eq("firm_id", firmId).single(),
    ) as { snapshot: Record<string, unknown> };
    expect(Object.keys(row.snapshot).sort()).toEqual(["facts", "firm", "list_place"]);
    expect(row.snapshot.firm).toMatchObject({ size_label: "solo", legal_form: "ltd" });
  });

  it("a firm that was called cannot be deleted, so its call, history and profile stay together", async () => {
    const firm = await world.firm({ label: "Day One Deleted" });
    const call = await world.startCall(firm.id, "ZZAUDIT Person A");
    must(await world.saveResult(call.data as string, "ZZAUDIT Person A", "no_answer"));
    // The call is a permanent record, and it holds the firm row (foreign key without cascade).
    expect(
      (await db().from("sales_call").delete().eq("firm_id", firm.id).select()).error?.message,
    ).toMatch(NO_RIGHT);
    expect(ownerRefusal(`delete from public.sales_call where firm_id = '${firm.id}'`)).toContain(
      "permanent",
    );
    expect((await db().from("firm").delete().eq("id", firm.id).select()).error).not.toBeNull();
    expect(must(await db().from("status_change").select("id").eq("firm_id", firm.id))).toHaveLength(
      2,
    );
    expect(
      must(await db().from("firm_profile_snapshot").select("firm_id").eq("firm_id", firm.id)),
    ).toHaveLength(1);
    // History and profile carry no foreign key to the firm row: they would outlive it in any case.
  });
});

describe("D. the call result and the script version on the call (protected by triggers since 20261228231000)", () => {
  /**
   * WAS BROKEN: sales_call and script_version had no guard. Reproduction, as the service role:
   *   update sales_call set result = 'joined', started_at = ..., script_version = ... where id = <a finished call>;
   *   delete from sales_call where id = <a finished call>;
   *   update script_version set content = ... where version = <a version calls were made with>;
   * all succeeded. Now each is refused by a trigger on the table (sales_call_guard, script_version_guard).
   * What goes wrong: the results page counts joined firms and call minutes from sales_call, and
   * "which script version works" from sales_call.script_version; an edit or a delete changes those
   * numbers without a trace. The text of a script version can be changed under the calls made with it.
   * Smallest fix (SQL): a BEFORE UPDATE OR DELETE trigger on sales_call that only lets record_result /
   * start_call fill in result and end time of an OPEN call (ended_at is null), and a BEFORE UPDATE OR
   * DELETE trigger on script_version that refuses once a call refers to the version.
   */
  let rewrite: { error: unknown; data: unknown };
  let removal: { error: unknown; data: unknown };
  let scriptRewrite: { error: unknown; data: unknown };
  beforeAll(async () => {
    const firm = await world.firm({ label: "Day One Unguarded" });
    const call = await world.startCall(firm.id, "ZZAUDIT Person A");
    must(
      await world.saveResult(call.data as string, "ZZAUDIT Person A", "not_interested", {
        p_not_interested_reason: "other",
      }),
    );
    rewrite = await db()
      .from("sales_call")
      .update({ result: "joined", started_at: new Date(0).toISOString() })
      .eq("id", call.data as string)
      .select("id");
    // Writes the value that is already there: nothing changes, but a guard would refuse the statement.
    const version = must(
      await db()
        .from("script_version")
        .select("version, approved_by")
        .eq("version", world.scriptVersion)
        .single(),
    ) as { version: number; approved_by: string };
    scriptRewrite = await db()
      .from("script_version")
      .update({ approved_by: version.approved_by })
      .eq("version", version.version)
      .eq("approved_by", version.approved_by)
      .select("version");
    removal = await db()
      .from("sales_call")
      .delete()
      .eq("id", call.data as string)
      .select("id");
  });

  test("a saved call result and its start time cannot be rewritten", () => {
    expect(rewrite.error).not.toBeNull();
  });
  test("a finished call cannot be deleted", () => {
    expect(removal.error).not.toBeNull();
  });
  test("a script version that calls were made with cannot be rewritten", () => {
    expect(scriptRewrite.error).not.toBeNull();
  });
});

describe.skipIf(!HAS_PSQL)(
  "D. the door left open for 'reset simulation' (one session of our own, rolled back)",
  () => {
    /**
     * WAS BROKEN, closed by migration 20261228230000. Since migration 20261228220000 the guards on status_change and firm_profile_snapshot
     * let a DELETE through when the session setting capzy.simulation_reset is 'on' and the call was
     * simulated. Any session can switch that setting on by hand, and every call the app can make is
     * simulated (startCallAction always passes p_is_simulated = true). So today the whole call history
     * can be erased with three statements. reset_simulation(group) does the same for a whole list.
     * Smallest fix (SQL): do not trust a session setting. Let reset_simulation run as SECURITY DEFINER
     * owned by a role of its own and let the guards check `current_user` = that role; and keep
     * simulated history in rows marked as simulated that the results never count, instead of deleting.
     */
    let out = "";
    beforeAll(() => {
      out = inRolledBackSession(`
      insert into firm (id, name, company_number) values ('00000000-0000-4000-8000-0000000d0001', 'Audit Test Door', 'ZZAUDITDOOR1');
      select start_call('00000000-0000-4000-8000-0000000d0001', 'ZZAUDIT Person A', (select max(version) from script_version), true, 'agreed', true) as call \\gset
      select record_result(:'call', 'ZZAUDIT Person A', 'joined');
      select 'BEFORE ' || count(*) from status_change where firm_id = '00000000-0000-4000-8000-0000000d0001';
      set local capzy.simulation_reset = 'on';
      delete from status_change where firm_id = '00000000-0000-4000-8000-0000000d0001';
      delete from sales_call where id = :'call';
      delete from firm_profile_snapshot where firm_id = '00000000-0000-4000-8000-0000000d0001';
      select 'AFTER ' || count(*) from status_change where firm_id = '00000000-0000-4000-8000-0000000d0001';
      select 'PROFILE ' || count(*) from firm_profile_snapshot where firm_id = '00000000-0000-4000-8000-0000000d0001';
    `);
    });

    it("the scenario ran: two history rows were written", () => {
      expect(tagged(out, "BEFORE")).toEqual(["2"]);
    });
    test("switching the session setting on by hand does not allow deleting status changes", () => {
      expect(tagged(out, "AFTER")).toEqual(["2"]);
    });
    test("switching the session setting on by hand does not allow deleting the profile at first contact", () => {
      expect(tagged(out, "PROFILE")).toEqual(["1"]);
    });

    it("with the setting on, the history and profile of a REAL (not simulated) call still cannot be deleted", () => {
      const real = inRolledBackSession(`
      insert into firm (id, name, company_number) values ('00000000-0000-4000-8000-0000000d0002', 'Audit Test Door Real', 'ZZAUDITDOOR2');
      select start_call('00000000-0000-4000-8000-0000000d0002', 'ZZAUDIT Person A', (select max(version) from script_version), true, 'agreed', false) as call \\gset
      select record_result(:'call', 'ZZAUDIT Person A', 'joined');
      set local capzy.simulation_reset = 'on';
      delete from status_change where firm_id = '00000000-0000-4000-8000-0000000d0002';
      delete from firm_profile_snapshot where firm_id = '00000000-0000-4000-8000-0000000d0002';
      select 'AFTER ' || count(*) from status_change where firm_id = '00000000-0000-4000-8000-0000000d0002';
      select 'PROFILE ' || count(*) from firm_profile_snapshot where firm_id = '00000000-0000-4000-8000-0000000d0002';
    `);
      expect(tagged(real, "AFTER")).toEqual(["2"]);
      expect(tagged(real, "PROFILE")).toEqual(["1"]);
    });

    /**
     * WAS BROKEN, also for REAL calls (closed by 20261228231000): the guards decide "simulated or real" by reading sales_call, and
     * sales_call itself is not guarded. Three statements erase the history of a real call:
     *   update sales_call set is_simulated = true where id = <real call>;
     *   set capzy.simulation_reset = 'on';
     *   delete from status_change where call_id = <real call>;
     * Fix (SQL): the trigger on sales_call described above (is_simulated, actor, firm, script version
     * and start time can never change; result and end time only while the call is open).
     */
    test("the history of a real call cannot be erased by first relabelling the call as simulated", () => {
      const chain = inRolledBackSession(`
      insert into firm (id, name, company_number) values ('00000000-0000-4000-8000-0000000d0003', 'Audit Test Door Chain', 'ZZAUDITDOOR3');
      select start_call('00000000-0000-4000-8000-0000000d0003', 'ZZAUDIT Person A', (select max(version) from script_version), true, 'agreed', false) as call \\gset
      select record_result(:'call', 'ZZAUDIT Person A', 'joined');
      update sales_call set is_simulated = true where id = :'call';
      set local capzy.simulation_reset = 'on';
      delete from status_change where firm_id = '00000000-0000-4000-8000-0000000d0003';
      select 'AFTER ' || count(*) from status_change where firm_id = '00000000-0000-4000-8000-0000000d0003';
    `);
      expect(tagged(chain, "AFTER")).toEqual(["2"]);
    });

    /**
     * WAS WEAK (closed by 20261228235500): a row trigger does not fire on TRUNCATE, and the app's role could TRUNCATE.
     * `truncate status_change` (or firm_profile_snapshot) as the service role empties the table.
     * Fix (SQL): `revoke truncate on status_change, firm_profile_snapshot, do_not_contact from service_role`
     * (and a BEFORE TRUNCATE statement trigger using forbid_change for the owner).
     */
    test("the app's role cannot TRUNCATE the permanent tables", () => {
      const priv = inRolledBackSession(
        `
      select 'TRUNC ' || t || ' ' || has_table_privilege('service_role', 'public.' || t, 'TRUNCATE')
        from unnest(array['status_change', 'firm_profile_snapshot', 'sales_call', 'script_version']) t;`,
        "postgres",
      );
      expect(tagged(priv, "TRUNC").sort()).toEqual([
        "firm_profile_snapshot false",
        "sales_call false",
        "script_version false",
        "status_change false",
      ]);
    });

    it("the reset itself still removes the history of a simulated call, and only through its own function", () => {
      const out = inRolledBackSession(
        `
      insert into firm (id, name, company_number) values ('00000000-0000-4000-8000-0000000d0004', 'Audit Test Door Reset', 'ZZAUDITDOOR4');
      select start_call('00000000-0000-4000-8000-0000000d0004', 'ZZAUDIT Person A', (select max(version) from script_version), true, 'agreed', true) as call \\gset
      select record_result(:'call', 'ZZAUDIT Person A', 'joined');
      insert into firm_group (id, city_key, seq, rules_version, is_demo, created_by) values ('00000000-0000-4000-8000-0000000d00aa', 'zzaudit-door-reset', 1, (select min(version) from list_rules_version), true, 'ZZAUDIT');
      insert into group_member (group_id, firm_id, position, slot, reason) values ('00000000-0000-4000-8000-0000000d00aa', '00000000-0000-4000-8000-0000000d0004', 1, 'solo', 'made-up');
      set local role service_role;
      \\echo STEP become-the-reset-role
      set local role capzy_simulation_reset;
      \\echo STEP end
      select 'RESET ' || (reset_simulation('00000000-0000-4000-8000-0000000d00aa') ->> 'calls_removed');
      select 'AFTER ' || count(*) from status_change where firm_id = '00000000-0000-4000-8000-0000000d0004';
      select 'USER ' || current_user;
    `,
        "postgres",
      );
      expect(
        out.slice(out.indexOf("STEP become-the-reset-role"), out.indexOf("STEP end")),
      ).toContain("ERROR");
      expect(tagged(out, "RESET")).toEqual(["1"]);
      expect(tagged(out, "AFTER")).toEqual(["0"]);
      expect(tagged(out, "USER")).toEqual(["service_role"]);
    });
  },
);
