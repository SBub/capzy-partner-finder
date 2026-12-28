-- The status history (status_change) and the profile at first contact (firm_profile_snapshot) are
-- append-only: a row is never changed, and never deleted. The one door is for the reset of a
-- simulation, and it is narrow: the switch alone opens nothing that belongs to a real call.
--
-- Fixture, all made-up and rolled back at the end:
--   firms   real call ...0a3-...01 (ZZPGTAP301), simulated call ...02 (ZZPGTAP302)
--   script  version -9001 on the line 'pgtap'
begin;
select plan(19);

insert into public.script_version (version, content, approved_by, line)
values (-9001, '{}'::jsonb, 'pgtap', 'pgtap');
insert into public.firm (id, name, company_number) values
  ('00000000-0000-0000-00a3-000000000001', 'Pgtap Made-up Real Call', 'ZZPGTAP301'),
  ('00000000-0000-0000-00a3-000000000002', 'Pgtap Made-up Simulated Call', 'ZZPGTAP302');

select public.start_call('00000000-0000-0000-00a3-000000000001', 'pgtap ann', -9001, true, 'agreed',
                         false);
select public.record_result(
  (select id from public.sales_call where firm_id = '00000000-0000-0000-00a3-000000000001'),
  'pgtap ann', 'not_interested'
);
select public.start_call('00000000-0000-0000-00a3-000000000002', 'pgtap ann', -9001, false,
                         'agreed', true);

-- What a call writes ---------------------------------------------------------------------------
select results_eq(
  $$select event, from_status, to_status, actor from public.status_change
    where firm_id = '00000000-0000-0000-00a3-000000000001' order by (event = 'result_saved')$$,
  $$values ('call_started', 'new', 'new', 'pgtap ann'),
           ('result_saved', 'new', 'not_interested', 'pgtap ann')$$,
  'a call writes two history rows: started, then the result, with who did it'
);
select is(
  (select count(*)::int from public.firm_profile_snapshot
    where firm_id = '00000000-0000-0000-00a3-000000000001'),
  1,
  'the profile at first contact is saved by the first call'
);

-- Append-only, switch off ----------------------------------------------------------------------
select throws_ok(
  $$update public.status_change set to_status = 'joined'
    where firm_id = '00000000-0000-0000-00a3-000000000001'$$,
  'P0001', 'UPDATE on status_change is not allowed: this record is permanent',
  'a history row cannot be changed'
);
select throws_ok(
  $$delete from public.status_change where firm_id = '00000000-0000-0000-00a3-000000000001'$$,
  'P0001', 'DELETE on status_change is not allowed: this record is permanent',
  'a history row cannot be deleted'
);
select throws_ok(
  $$delete from public.status_change where firm_id = '00000000-0000-0000-00a3-000000000002'$$,
  'P0001', 'DELETE on status_change is not allowed: this record is permanent',
  'a history row of a simulated call cannot be deleted either, outside the reset'
);
select throws_ok(
  $$update public.firm_profile_snapshot set snapshot = '{}'::jsonb
    where firm_id = '00000000-0000-0000-00a3-000000000001'$$,
  'P0001', 'UPDATE on firm_profile_snapshot is not allowed: this record is permanent',
  'the profile at first contact cannot be changed'
);
select throws_ok(
  $$delete from public.firm_profile_snapshot
    where firm_id = '00000000-0000-0000-00a3-000000000001'$$,
  'P0001', 'DELETE on firm_profile_snapshot is not allowed: this record is permanent',
  'the profile at first contact cannot be deleted'
);
set local role service_role;
select throws_ok(
  $$delete from public.status_change where firm_id = '00000000-0000-0000-00a3-000000000001'$$,
  '42501', 'permission denied for table status_change',
  'the server role cannot delete a history row: it has no right to write the table at all'
);
reset role;
select lives_ok(
  $$insert into public.status_change (firm_id, from_status, to_status, event, actor)
    values ('00000000-0000-0000-00a3-000000000001', 'not_interested', 'not_interested',
            'reopened', 'pgtap ann')$$,
  'a new history row can always be added'
);

-- The old switch opens nothing -------------------------------------------------------------------
-- Until 20261228230000 a session setting opened the guards. Anyone can set a setting, so it no
-- longer counts: only the reset function, which runs as a role of its own, may remove the history
-- of a SIMULATED call.
select set_config('capzy.simulation_reset', 'on', true);
select throws_ok(
  $$delete from public.status_change where firm_id = '00000000-0000-0000-00a3-000000000002'$$,
  'P0001', 'DELETE on status_change is not allowed: this record is permanent',
  'switching the old session setting on by hand does not allow deleting history'
);
select throws_ok(
  $$delete from public.firm_profile_snapshot
    where firm_id = '00000000-0000-0000-00a3-000000000002'$$,
  'P0001', 'DELETE on firm_profile_snapshot is not allowed: this record is permanent',
  'nor the profile at first contact'
);
select set_config('capzy.simulation_reset', '', true);
select throws_ok(
  $$update public.sales_call set is_simulated = true
    where firm_id = '00000000-0000-0000-00a3-000000000001'$$,
  'P0001', null,
  'a real call cannot be relabelled as simulated to get at its history'
);

-- The reset itself ---------------------------------------------------------------------------------
insert into public.list_rules_version (version, settings, approved_by) values (-9001, '{}'::jsonb, 'pgtap');
insert into public.firm_group (id, city_key, seq, rules_version, is_demo, created_by)
values ('00000000-0000-0000-00a3-0000000000aa', 'zzpgtap-place-3', 1, -9001, true, 'pgtap');
insert into public.group_member (group_id, firm_id, position, slot, reason) values
  ('00000000-0000-0000-00a3-0000000000aa', '00000000-0000-0000-00a3-000000000001', 1, 'solo', 'pgtap'),
  ('00000000-0000-0000-00a3-0000000000aa', '00000000-0000-0000-00a3-000000000002', 2, 'solo', 'pgtap');
set local role service_role;
select lives_ok(
  $$select public.reset_simulation('00000000-0000-0000-00a3-0000000000aa')$$,
  'the server role can run the reset of a list'
);
reset role;
select is(
  (select count(*)::int from public.status_change where firm_id = '00000000-0000-0000-00a3-000000000002')
  + (select count(*)::int from public.sales_call where firm_id = '00000000-0000-0000-00a3-000000000002')
  + (select count(*)::int from public.firm_profile_snapshot where firm_id = '00000000-0000-0000-00a3-000000000002'),
  0,
  'the reset removes the simulated call with its history and its first-contact profile'
);
select is(
  (select count(*)::int from public.sales_call where firm_id = '00000000-0000-0000-00a3-000000000001'),
  1,
  'the reset leaves the real call of the same list alone'
);
select is(
  (select p.proowner::regrole::text || ' ' || p.prosecdef::text || ' ' || r.rolcanlogin::text
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_roles r on r.oid = p.proowner
    where n.nspname = 'capzy_private' and p.proname = 'reset_simulation'),
  'capzy_simulation_reset true false',
  'the reset runs as a role of its own that nobody can log in as'
);
select is(
  (select count(*)::int from pg_auth_members m
    where m.roleid = 'capzy_simulation_reset'::regrole and m.set_option),
  0,
  'and no other role may switch to that role'
);

select is(
  (select count(*)::int from public.status_change
    where firm_id = '00000000-0000-0000-00a3-000000000001'),
  3,
  'after all of that the history of the real call is complete'
);
select is(
  (select count(*)::int from public.firm_profile_snapshot
    where firm_id = '00000000-0000-0000-00a3-000000000001'),
  1,
  'and so is its profile at first contact'
);

select * from finish();
rollback;
