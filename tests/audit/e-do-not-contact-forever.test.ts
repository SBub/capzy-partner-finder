/**
 * E. Never contact a firm again after it said "do not contact", whatever happens to its row.
 *
 * How it is enforced (all in the database):
 *  - record_result of a REAL call writes a row in do_not_contact. That table has no link to the firm
 *    row, and a trigger refuses every UPDATE and DELETE on it.
 *  - a trigger on firm gives a newly inserted firm the status "do not contact" when its company
 *    number, Google place id or website address is in that table;
 *  - start_call and create_group look the firm up in that table every time;
 *  - a trigger on firm_status refuses to change a real "do not contact" status.
 *
 * A SIMULATED call (the only kind the app can start today) writes no permanent record, on purpose:
 * nobody real asked us to stop. So the permanent path is exercised here by real (not simulated)
 * calls. Those run in a database session that is rolled back at the end, so no permanent made-up
 * row is left behind by this file.
 */
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { db, must } from "@/lib/db";
import { HAS_PSQL, inRolledBackSession, makeWorld, tagged, type World } from "./helpers";
import { NO_RIGHT, ownerRefusal, ownerUpdate } from "../setup/owner";

let world: World;
beforeAll(async () => {
  world = await makeWorld();
});
afterAll(() => world.cleanup());

const F1 = "00000000-0000-4000-8000-0000000e0001";
const F2 = "00000000-0000-4000-8000-0000000e0002";
const F3 = "00000000-0000-4000-8000-0000000e0003";
const F4 = "00000000-0000-4000-8000-0000000e0004";
const F5 = "00000000-0000-4000-8000-0000000e0005";
const F6 = "00000000-0000-4000-8000-0000000e0006";
const SCRIPT = "(select max(version) from script_version)";

describe.skipIf(!HAS_PSQL)(
  "E. after a real call ended with 'do not contact' (one session, rolled back)",
  () => {
    let out = "";
    beforeAll(() => {
      out = inRolledBackSession(`
      insert into firm (id, name, company_number, google_place_id, website_domain)
        values ('${F1}', 'Audit Test Stop', 'ZZAUDITE0001', 'ZZAUDIT-PLACE-E1', 'zzaudit-stop.example');
      select start_call('${F1}', 'ZZAUDIT Person A', ${SCRIPT}, true, 'agreed', false) as call \\gset
      select record_result(:'call', 'ZZAUDIT Person A', 'do_not_contact');
      select 'TOMB ' || company_number || ' ' || google_place_id || ' ' || website_domain || ' ' || set_by from do_not_contact where company_number = 'ZZAUDITE0001';

      \\echo STEP edit-record
      update do_not_contact set company_number = 'ZZAUDITOTHER' where company_number = 'ZZAUDITE0001';
      \\echo STEP delete-record
      delete from do_not_contact where company_number = 'ZZAUDITE0001';
      \\echo STEP change-status
      update firm_status set status = 'new' where firm_id = '${F1}';
      \\echo STEP change-status-with-setting
      set local capzy.simulation_reset = 'on';
      update firm_status set status = 'new' where firm_id = '${F1}';
      \\echo STEP relabel-as-simulated
      update firm_status set status_is_simulated = true where firm_id = '${F1}';
      \\echo STEP relabel-and-change
      update firm_status set status = 'new', status_is_simulated = true where firm_id = '${F1}';
      select 'STATUS1 ' || coalesce((select status from firm_status where firm_id = '${F1}'), 'no row');
      \\echo STEP delete-status-row
      delete from firm_status where firm_id = '${F1}';
      \\echo STEP call-again
      select start_call('${F1}', 'ZZAUDIT Person B', ${SCRIPT}, true, 'agreed', true);
      \\echo STEP end-steps

      -- A firm that was really called can no longer be deleted: its call is a permanent record and
      -- holds the firm row. The nearest thing that can happen: the row loses its keys (an edit by
      -- hand, a merge) and the firm is found again by a later search.
      \\echo STEP delete-call
      delete from sales_call where firm_id = '${F1}';
      \\echo STEP delete-firm
      delete from firm where id = '${F1}';
      \\echo STEP end-steps
      update firm set company_number = 'ZZAUDITE0001X', google_place_id = null, website_domain = null where id = '${F1}';
      select 'STATUS_AFTER_KEYS_LOST ' || status from firm_status where firm_id = '${F1}';
      select 'TOMB_AFTER_DELETE ' || count(*) from do_not_contact where company_number = 'ZZAUDITE0001';
      insert into firm (id, name, company_number) values ('${F2}', 'Audit Test Stop Again', 'ZZAUDITE0001');
      select 'REFOUND_BY_NUMBER ' || status from firm_status where firm_id = '${F2}';
      insert into firm (id, name, google_place_id) values ('${F3}', 'Audit Test Stop Listing', 'ZZAUDIT-PLACE-E1');
      select 'REFOUND_BY_PLACE ' || status from firm_status where firm_id = '${F3}';
      insert into firm (id, name, company_number, website_domain) values ('${F4}', 'Audit Test Stop New Company', 'ZZAUDITE0004', 'zzaudit-stop.example');
      select 'REFOUND_BY_WEBSITE ' || status from firm_status where firm_id = '${F4}';
      \\echo STEP call-refound
      select start_call('${F2}', 'ZZAUDIT Person B', ${SCRIPT}, true, 'agreed', true);
      \\echo STEP group-refound
      select create_group('zzaudit-e-rolled-back', 1, (select max(version) from list_rules_version), 'ZZAUDIT Person B', null,
        '[{"firm_id": "${F2}", "position": 1, "slot": "solo", "reason": "made-up"}]'::jsonb);
      \\echo STEP end-steps

      -- the website address is learned only later (the search attaches it with an UPDATE)
      insert into firm (id, name, company_number) values ('${F5}', 'Audit Test Stop Later Website', 'ZZAUDITE0005');
      update firm set website_domain = 'zzaudit-stop.example' where id = '${F5}';
      select 'LATER_WEBSITE_STATUS ' || status from firm_status where firm_id = '${F5}';
      \\echo STEP call-later-website
      select start_call('${F5}', 'ZZAUDIT Person B', ${SCRIPT}, true, 'agreed', true);
      \\echo STEP end-steps

      -- same website written with capital letters, as a person would type or paste it
      insert into firm (id, name, company_number, website_domain) values ('${F6}', 'Audit Test Stop Capitals', 'ZZAUDITE0006', 'ZZAudit-Stop.example');
      select 'CAPITALS_STATUS ' || status from firm_status where firm_id = '${F6}';
    `);
    });

    /** What the database answered to the statement(s) after `\echo STEP name`. */
    const step = (name: string) => {
      const from = out.indexOf(`STEP ${name}\n`);
      if (from < 0) throw new Error(`step ${name} did not run:\n${out}`);
      return out.slice(from, out.indexOf("STEP ", from + 5));
    };

    it("a permanent record is written with company number, Google place id and website address", () => {
      expect(tagged(out, "TOMB")).toEqual([
        "ZZAUDITE0001 ZZAUDIT-PLACE-E1 zzaudit-stop.example ZZAUDIT Person A",
      ]);
    });

    it("the permanent record cannot be edited or deleted", () => {
      expect(step("edit-record")).toContain("ERROR");
      expect(step("delete-record")).toContain("ERROR");
      expect(tagged(out, "TOMB_AFTER_DELETE")).toEqual(["1"]);
    });

    it("the status cannot be changed, relabelled as simulated, or removed", () => {
      expect(step("change-status")).toMatch(NO_RIGHT);
      expect(step("relabel-as-simulated")).toMatch(NO_RIGHT);
      expect(step("relabel-and-change")).toMatch(NO_RIGHT);
      expect(tagged(out, "STATUS1")).toEqual(["do_not_contact"]);
    });

    // The known regression of 28 Dec: the guard had a switch (a session setting) that opened it.
    it("someone who switches the session setting capzy.simulation_reset on by hand still cannot change it", () => {
      expect(step("change-status-with-setting")).toMatch(NO_RIGHT);
    });

    /**
     * WAS WEAK (closed by 20261228235000): nothing stopped `delete from firm_status where firm_id = ...`.
     * With the row gone the firm shows no status. A call is still refused through the permanent record,
     * so nobody is phoned; the firm page and the list just stop saying why.
     * Fix (SQL): `create trigger firm_status_no_delete before delete on firm_status ... when (pg_trigger_depth() = 0)`
     * that raises, so only the cascade from deleting the firm itself may remove the row.
     */
    test("the status row itself cannot be deleted", () => {
      expect(step("delete-status-row")).toContain("ERROR");
    });

    it("the firm cannot be called, even after its status row was removed by hand", () => {
      expect(step("call-again")).toContain("do_not_contact");
    });

    it("the firm and its real call cannot be deleted, and the firm keeps its status when its row loses its keys", () => {
      expect(step("delete-call")).toContain("ERROR");
      expect(step("delete-firm")).toContain("ERROR");
      expect(tagged(out, "STATUS_AFTER_KEYS_LOST")).toEqual(["do_not_contact"]);
    });

    it("does not depend on the firm row: found again by company number, by Google place id, or by website, it starts as 'do not contact'", () => {
      expect(tagged(out, "REFOUND_BY_NUMBER")).toEqual(["do_not_contact"]);
      expect(tagged(out, "REFOUND_BY_PLACE")).toEqual(["do_not_contact"]);
      expect(tagged(out, "REFOUND_BY_WEBSITE")).toEqual(["do_not_contact"]);
    });

    it("the firm found again cannot be called and cannot be put in a list", () => {
      expect(step("call-refound")).toContain("do_not_contact");
      expect(step("group-refound")).toContain("member_not_allowed");
    });

    it("a firm whose website is learned later still cannot be called", () => {
      expect(step("call-later-website")).toContain("do_not_contact");
    });

    /**
     * WAS WEAK (closed by 20261228235000): the status was set only when the firm row was INSERTED. When the matching website or Google
     * place id is attached later (which is how the search works: firm first, website afterwards), the
     * firm keeps the status "new". It can still not be called or listed (previous test), but a firm
     * page opened by its address shows "new" with a Call button that then answers with an error.
     * Fix (SQL): make the trigger `after insert or update of company_number, google_place_id, website_domain on firm`
     * and let it update firm_status to do_not_contact when is_do_not_contact(...) is true.
     */
    test("a firm whose website is learned later shows 'do not contact'", () => {
      expect(tagged(out, "LATER_WEBSITE_STATUS")).toEqual(["do_not_contact"]);
    });

    /**
     * WAS WEAK (closed by 20261228235000, website_key()): the match was exact text. The app saves website addresses in small letters, so this needs
     * a row written another way (an import, the planned upload of partners, a hand edit).
     * The match is never by name: a firm that comes back with a new company number, a new listing and
     * a new website is a new firm to the tool.
     * Fix (SQL): compare lower(website_domain) and upper(company_number) in is_do_not_contact, and add
     * a check constraint `website_domain = lower(website_domain)` on firm and do_not_contact.
     */
    test("the same website written with capital letters is recognised", () => {
      expect(tagged(out, "CAPITALS_STATUS")).toEqual(["do_not_contact"]);
    });

    /** WAS WEAK (closed by 20261228235500): a row trigger does not fire on TRUNCATE. The right is revoked and a statement trigger refuses it. */
    test("the app's role cannot empty the permanent table with TRUNCATE", () => {
      const priv = inRolledBackSession(
        "select 'TRUNC ' || has_table_privilege('service_role', 'public.do_not_contact', 'TRUNCATE');",
        "postgres",
      );
      expect(tagged(priv, "TRUNC")).toEqual(["false"]);
    });
  },
);

describe("E. the list picker", () => {
  it("leaves out a firm that matches a permanent record even when its status still says 'new'", async () => {
    // Read-only against the pick code: a candidate is marked from the do_not_contact table, not from its status.
    const { failedCheck, parseListRules } = await import("@/lib/pick");
    const rules = must(
      await db()
        .from("list_rules_version")
        .select("settings")
        .order("version", { ascending: false })
        .limit(1)
        .single(),
    ) as { settings: unknown };
    const firm = {
      id: "x",
      name: "Audit Test",
      company_number: "ZZAUDIT",
      google_place_id: null,
      website_domain: null,
      legal_form: "ltd",
      size_label: "solo",
      practice_key: null,
    };
    const candidate = {
      firm,
      facts: new Map(),
      status: "new",
      inEarlierGroup: false,
      addressKeys: [],
      sameAs: [],
      possibleSameAs: [],
      isExistingPartner: false,
      isDoNotContact: true,
    };
    const failed = failedCheck(candidate as never, parseListRules(rules.settings));
    expect(failed).not.toBeNull();
    expect(JSON.stringify(failed)).toMatch(/do.not.contact/i);
  });
});

describe("E. after a SIMULATED call ended with 'do not contact' (the only call the app can make today)", () => {
  let firm: { id: string; companyNumber: string | null };
  let recordsWritten = 0;
  let labelledSimulated: boolean | null = null;
  beforeAll(async () => {
    firm = await world.firm({ label: "Simulated Stop" });
    const call = await world.startCall(firm.id, "ZZAUDIT Person A");
    must(await world.saveResult(call.data as string, "ZZAUDIT Person A", "do_not_contact"));
    recordsWritten = (
      must(
        await db().from("do_not_contact").select("id").eq("company_number", firm.companyNumber!),
      ) as unknown[]
    ).length;
    const row = must(
      await db().from("firm_status").select("status_is_simulated").eq("firm_id", firm.id).single(),
    ) as { status_is_simulated: boolean };
    labelledSimulated = row.status_is_simulated;
  });

  it("the firm is shown as 'do not contact', labelled as simulated, and cannot be called again", async () => {
    expect((await world.status(firm.id)).status).toBe("do_not_contact");
    expect(labelledSimulated).toBe(true);
    // Refused with the right reason (it used to say "firm_taken": someone else holds it).
    expect((await world.startCall(firm.id, "ZZAUDIT Person B")).error?.message).toContain(
      "do_not_contact",
    );
    expect((await world.status(firm.id)).reserved_by).toBeNull();
  });

  it("no permanent record is written (by design: nobody real asked us to stop)", () => {
    expect(recordsWritten).toBe(0);
  });

  it("a status that is not from a simulated call cannot be passed off as simulated to get around the guard", async () => {
    const other = await world.firm({ label: "Stop By Hand" });
    ownerUpdate("firm_status", { status: "do_not_contact" }, { firm_id: other.id });
    expect(
      (
        await db()
          .from("firm_status")
          .update({ status_is_simulated: true })
          .eq("firm_id", other.id)
          .select()
      ).error?.message,
    ).toMatch(NO_RIGHT);
    expect(
      (await db().from("firm_status").update({ status: "new" }).eq("firm_id", other.id).select())
        .error?.message,
    ).toMatch(NO_RIGHT);
    expect(
      ownerRefusal(
        `update public.firm_status set status_is_simulated = true where firm_id = '${other.id}'`,
      ),
    ).toContain("permanent");
    expect(
      ownerRefusal(`update public.firm_status set status = 'new' where firm_id = '${other.id}'`),
    ).toContain("permanent");
  });
});
