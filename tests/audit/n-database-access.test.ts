/**
 * N. Never let anyone but the app's own server role read or write the database.
 *
 * Enforced in the database: row-level security is on for every table with no policy (so the public
 * roles see nothing), every privilege of the public roles on tables, sequences and functions is
 * revoked, and no function runs with its owner's rights.
 * The catalog is read, and the public roles are tried, in a session of our own that is rolled back.
 */
import { describe, expect, it, test } from "vitest";
import { HAS_PSQL, inRolledBackSession, tagged } from "./helpers";

describe.skipIf(!HAS_PSQL)("N. access to the database", () => {
  it("every table has row-level security switched on, and none has a policy that opens it", () => {
    const out = inRolledBackSession(
      `
      select 'TABLES ' || count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p');
      select 'NO_RLS ' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity;
      select 'POLICY ' || tablename || '.' || policyname from pg_policies where schemaname = 'public';
      select 'VIEW ' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('v', 'm');
    `,
      "postgres",
    );
    expect(Number(tagged(out, "TABLES")[0])).toBeGreaterThanOrEqual(20);
    expect(tagged(out, "NO_RLS")).toEqual([]);
    expect(tagged(out, "POLICY")).toEqual([]);
    expect(tagged(out, "VIEW")).toEqual([]); // a view would run with its owner's rights and skip row-level security
  });

  it("the public roles hold no privilege on any table, sequence or function", () => {
    const out = inRolledBackSession(
      `
      select 'TABLE_GRANT ' || grantee || ' ' || table_name || ' ' || privilege_type from information_schema.role_table_grants
       where table_schema = 'public' and grantee in ('anon', 'authenticated', 'PUBLIC');
      select 'FUNC_GRANT ' || r.rolname || ' ' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        cross join (select rolname from pg_roles where rolname in ('anon', 'authenticated')) r
       where n.nspname = 'public' and has_function_privilege(r.rolname, p.oid, 'EXECUTE');
      select 'FUNC_PUBLIC ' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0));
      select 'SEQ_GRANT ' || r.rolname || ' ' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        cross join (select rolname from pg_roles where rolname in ('anon', 'authenticated')) r
       where n.nspname = 'public' and c.relkind = 'S' and has_sequence_privilege(r.rolname, c.oid, 'USAGE');
      select 'DEFINER ' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_roles o on o.oid = p.proowner
       where n.nspname = 'public' and p.prosecdef
         and (o.rolname <> 'capzy_records' or o.rolcanlogin or o.rolsuper
              or not coalesce((select bool_or(c like 'search_path=%') from unnest(p.proconfig) c), false));
      select 'RECORDS_ROLE ' || rolcanlogin || ' ' || rolsuper || ' ' || (select count(*) from pg_auth_members m where m.roleid = r.oid and (m.set_option or m.inherit_option)) from pg_roles r where rolname = 'capzy_records';
      select 'TRIGGER_RIGHT ' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p') and has_table_privilege('service_role', c.oid, 'TRIGGER');
      select 'RECORD_WRITE ' || t || ' ' || p from unnest(array['sales_call','status_change','firm_status','firm_profile_snapshot','do_not_contact','script_version','call_transcript','call_doubt','transcript_event','group_member','firm_group','simulation_run','suggestion_check']) t,
             unnest(array['INSERT','UPDATE','DELETE','TRUNCATE']) p where has_table_privilege('service_role', 'public.' || t, p);
      select 'DEFINER_ELSEWHERE ' || n.nspname || '.' || p.proname || ' ' || pg_get_userbyid(p.proowner) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.prosecdef and n.nspname not in ('pg_catalog', 'information_schema') and pg_get_userbyid(p.proowner) in ('postgres', 'capzy_simulation_reset');
      select 'RESET_ROLE ' || rolcanlogin || ' ' || rolsuper || ' ' || (select count(*) from pg_auth_members m where m.roleid = r.oid and m.set_option) from pg_roles r where rolname = 'capzy_simulation_reset';
      select 'RESET_GRANT ' || r.rolname from (select rolname from pg_roles where rolname in ('anon', 'authenticated')) r
       where has_function_privilege(r.rolname, 'capzy_private.reset_simulation(uuid)', 'EXECUTE') or has_schema_privilege(r.rolname, 'capzy_private', 'USAGE');
    `,
      "postgres",
    );
    expect(tagged(out, "TABLE_GRANT")).toEqual([]);
    expect(tagged(out, "FUNC_GRANT")).toEqual([]);
    expect(tagged(out, "FUNC_PUBLIC")).toEqual([]);
    expect(tagged(out, "SEQ_GRANT")).toEqual([]);
    // A function in the served schema runs with its owner's rights only when that owner is the record
    // writer (a role nobody can log in as or switch to) and its search_path is pinned.
    expect(tagged(out, "DEFINER")).toEqual([]);
    expect(tagged(out, "RECORDS_ROLE")).toEqual(["false false 0"]);
    // The app's role cannot write a record table directly.
    expect(tagged(out, "RECORD_WRITE")).toEqual([]);
    // Nor attach a trigger to any table: it would run with the record writer's rights.
    expect(tagged(out, "TRIGGER_RIGHT")).toEqual([]);
    // The one function that runs with its owner's rights: the simulation reset. It is outside the
    // schema the API serves, owned by a role nobody can log in as or switch to, and closed to the
    // public roles. (Functions of Supabase's own extensions are not ours and not listed.)
    expect(tagged(out, "DEFINER_ELSEWHERE")).toEqual([
      "capzy_private.reset_simulation capzy_simulation_reset",
    ]);
    expect(tagged(out, "RESET_ROLE")).toEqual(["false false 0"]);
    expect(tagged(out, "RESET_GRANT")).toEqual([]);
  });

  it.each(["anon", "authenticated"] as const)(
    "a session as '%s' can read nothing, write nothing and call nothing",
    (role) => {
      const out = inRolledBackSession(
        `
      \\echo STEP read
      select count(*) from firm;
      \\echo STEP read-records
      select count(*) from do_not_contact;
      \\echo STEP write
      insert into firm (name, company_number) values ('Audit Test Anon', 'ZZAUDITANON');
      \\echo STEP change
      update firm_status set status = 'joined';
      \\echo STEP call-function
      select is_do_not_contact('ZZAUDIT', null, null);
      \\echo STEP start-call
      select start_call(gen_random_uuid(), 'ZZAUDIT Person A', 1, true, 'agreed', true);
      \\echo STEP end
    `,
        role,
      );
      const steps = out.split(/STEP /).slice(1, -1);
      expect(steps).toHaveLength(6);
      for (const step of steps) expect(step).toContain("permission denied");
    },
  );

  it("the web address of the database answers nothing without the server key", async () => {
    const url = process.env.SUPABASE_URL;
    for (const table of ["firm", "do_not_contact", "sales_call"]) {
      const res = await fetch(`${url}/rest/v1/${table}?select=*&limit=1`);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(Array.isArray(await res.json().catch(() => null))).toBe(false);
    }
  });

  /**
   * The tests clean up their made-up rows as the database owner, with the triggers switched off for
   * one transaction (scripts/test-purge.sh). The app's role must not be able to do the same: that
   * switch would open every permanent table at once.
   */
  test("the app's role cannot switch the triggers off, and cannot become a role that can", () => {
    const out = inRolledBackSession(`
      \\echo STEP replica
      set local session_replication_role = replica;
      \\echo STEP disable
      alter table sales_call disable trigger sales_call_permanent;
      \\echo STEP end
      select 'ROLE ' || current_user || ' ' || current_setting('session_replication_role');
      select 'CAN ' || r.rolname || ' ' || has_parameter_privilege(r.rolname, 'session_replication_role', 'SET') from pg_roles r where r.rolname in ('service_role', 'anon', 'authenticated');
      -- The roles the API connects and works as are not members of the owner or of the reset role, so they cannot become them.
      select 'MEMBER ' || a.rolname || ' ' || o.rolname from pg_roles a, pg_roles o
       where a.rolname in ('authenticator', 'service_role', 'anon', 'authenticated') and o.rolname in ('postgres', 'supabase_admin', 'capzy_simulation_reset')
         and pg_has_role(a.rolname, o.rolname, 'MEMBER');
    `);
    for (const [from, to] of [
      ["replica", "disable"],
      ["disable", "end"],
    ]) {
      expect(out.slice(out.indexOf(`STEP ${from}`), out.indexOf(`STEP ${to}`)), from).toContain(
        "ERROR",
      );
    }
    expect(tagged(out, "ROLE")).toEqual(["service_role origin"]);
    expect(tagged(out, "CAN").sort()).toEqual([
      "anon false",
      "authenticated false",
      "service_role false",
    ]);
    expect(tagged(out, "MEMBER")).toEqual([]);
  });

  /**
   * WAS WEAK (closed by 20261228238500): the schema's DEFAULT privileges (set by Supabase) gave the
   * public roles full rights on every table, sequence and function created later.
   * NOW: what the migration role creates starts closed. The check covers every role that owns
   * something in the schema. Supabase's own admin role keeps its defaults: only that role can change
   * them, it runs no migration and owns nothing here (the test would show it if that changed).
   */
  test("a table or function added later is closed to the public roles by default", () => {
    const out = inRolledBackSession(
      `
      select 'DEFAULT ' || pg_get_userbyid(d.defaclrole) || ' ' || d.defaclobjtype || ' ' || coalesce(nullif(pg_get_userbyid(a.grantee), 'unknown (OID=0)'), 'PUBLIC')
        from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace, aclexplode(d.defaclacl) a
       where n.nspname = 'public' and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))
         and (d.defaclrole in (select c.relowner from pg_class c where c.relnamespace = n.oid)
              or d.defaclrole in (select p.proowner from pg_proc p where p.pronamespace = n.oid))
       group by 1;
      select 'OWNER ' || pg_get_userbyid(c.relowner) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' group by 1;
      create table zzaudit_later_table (id int generated always as identity);
      create function zzaudit_later_function() returns int language sql as 'select 1';
      select 'LATER ' || has_table_privilege('anon', 'public.zzaudit_later_table', 'SELECT') || ' ' || has_table_privilege('authenticated', 'public.zzaudit_later_table', 'SELECT')
        || ' ' || has_sequence_privilege('anon', 'public.zzaudit_later_table_id_seq', 'USAGE');
      select 'LATER_FUNCTION ' || has_function_privilege('anon', 'public.zzaudit_later_function()', 'EXECUTE') || ' ' || has_function_privilege('authenticated', 'public.zzaudit_later_function()', 'EXECUTE');
    `,
      "postgres",
    );
    expect(tagged(out, "LATER")).toEqual(["false false false"]);
    expect(tagged(out, "LATER_FUNCTION")).toEqual(["false false"]);
    expect(tagged(out, "DEFAULT")).toEqual([]);
    expect(tagged(out, "OWNER")).toEqual(["postgres"]);
  });
});
