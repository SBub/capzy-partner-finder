-- "Do not contact" is the end. The permanent record (table do_not_contact) can never be changed or
-- deleted, with or without the simulation switch. A real "do not contact" status can never change
-- or be relabelled as simulated. A firm that is deleted and found again starts as "do not contact",
-- cannot be called and cannot be put in a group. A simulated call writes no permanent record.
--
-- Fixture, all made-up and rolled back at the end:
--   firms   real ...0a2-...01 (ZZPGTAP201), simulated ...02 (ZZPGTAP202), sister of real ...03
--   script  version -9001 on the line 'pgtap'; list rules version -9001
begin;
select plan(34);

insert into public.script_version (version, content, approved_by, line)
values (-9001, '{}'::jsonb, 'pgtap', 'pgtap');
insert into public.list_rules_version (version, settings, approved_by)
values (-9001, '{}'::jsonb, 'pgtap');
insert into public.firm (id, name, company_number, practice_key) values
  ('00000000-0000-0000-00a2-000000000001', 'Pgtap Made-up Real', 'ZZPGTAP201', 'zzpgtap-practice-3'),
  ('00000000-0000-0000-00a2-000000000002', 'Pgtap Made-up Simulated', 'ZZPGTAP202', null),
  ('00000000-0000-0000-00a2-000000000003', 'Pgtap Made-up Sister', 'ZZPGTAP203', 'zzpgtap-practice-3');

-- A real call that ends in "do not contact" ---------------------------------------------------
select public.start_call('00000000-0000-0000-00a2-000000000001', 'pgtap ann', -9001, true, 'agreed',
                         false);
select public.record_result(
  (select id from public.sales_call where firm_id = '00000000-0000-0000-00a2-000000000001'),
  'pgtap ann', 'do_not_contact'
);

select is(
  (select count(*)::int from public.do_not_contact where company_number = 'ZZPGTAP201'),
  1,
  'a real "do not contact" result writes the permanent record'
);
select is(
  (select status from public.firm_status where firm_id = '00000000-0000-0000-00a2-000000000001'),
  'do_not_contact',
  'and sets the status of the firm'
);

-- The permanent record -------------------------------------------------------------------------
select throws_ok(
  $$update public.do_not_contact set company_number = 'ZZPGTAP299'
    where company_number = 'ZZPGTAP201'$$,
  'P0001', 'UPDATE on do_not_contact is not allowed: this record is permanent',
  'the permanent record cannot be changed'
);
select throws_ok(
  $$delete from public.do_not_contact where company_number = 'ZZPGTAP201'$$,
  'P0001', 'DELETE on do_not_contact is not allowed: this record is permanent',
  'the permanent record cannot be deleted'
);
select set_config('capzy.simulation_reset', 'on', true);
select throws_ok(
  $$delete from public.do_not_contact where company_number = 'ZZPGTAP201'$$,
  'P0001', 'DELETE on do_not_contact is not allowed: this record is permanent',
  'the permanent record cannot be deleted with the simulation switch on either'
);
set local role service_role;
select throws_ok(
  $$delete from public.do_not_contact where company_number = 'ZZPGTAP201'$$,
  '42501', 'permission denied for table do_not_contact',
  'the server role cannot delete the permanent record: it has no right to write the table at all'
);
reset role;

-- The status -----------------------------------------------------------------------------------
select throws_ok(
  $$update public.firm_status set status = 'new'
    where firm_id = '00000000-0000-0000-00a2-000000000001'$$,
  'P0001', 'do_not_contact is permanent',
  'a real "do not contact" status cannot change, also with the simulation switch on'
);
select throws_ok(
  $$update public.firm_status set status_is_simulated = true
    where firm_id = '00000000-0000-0000-00a2-000000000001'$$,
  'P0001', 'do_not_contact is permanent',
  'a real "do not contact" status cannot be relabelled as simulated'
);
select set_config('capzy.simulation_reset', '', true);
select throws_ok(
  $$update public.firm_status set status = 'new'
    where firm_id = '00000000-0000-0000-00a2-000000000001'$$,
  'P0001', 'do_not_contact is permanent',
  'a real "do not contact" status cannot change with the switch off'
);
select lives_ok(
  $$update public.firm_status set notes_missing = true
    where firm_id = '00000000-0000-0000-00a2-000000000001'$$,
  'another column of that row can still be updated'
);

-- Everyone else is kept away from the firm and its practice -------------------------------------
select throws_ok(
  $$select public.start_call('00000000-0000-0000-00a2-000000000001', 'pgtap bob', -9001, true,
                             'agreed', true)$$,
  'P0001', 'do_not_contact',
  'the firm cannot be called again'
);
select throws_ok(
  $$select public.start_call('00000000-0000-0000-00a2-000000000003', 'pgtap bob', -9001, true,
                             'agreed', true)$$,
  'P0001', 'do_not_contact',
  'a sister company of the same practice cannot be called either'
);
select throws_like(
  $$select public.create_group('zzpgtap-place-2', 1, -9001, 'pgtap', null,
      '[{"firm_id": "00000000-0000-0000-00a2-000000000001", "position": 1, "slot": "solo",
         "reason": "pgtap"}]'::jsonb)$$,
  'member_not_allowed%',
  'the firm cannot be put in a group'
);

-- Found again ----------------------------------------------------------------------------------
-- A firm that was really called cannot be deleted any more: its call is a permanent record and
-- holds the firm row. The nearest thing that can happen is that the row loses its company number
-- (an edit by hand) and a later search finds the firm again under that number.
select throws_ok(
  $$delete from public.sales_call where firm_id = '00000000-0000-0000-00a2-000000000001'$$,
  'P0001', 'DELETE on sales_call is not allowed: a call is a permanent record',
  'the real call of the firm cannot be deleted'
);
select throws_ok(
  $$delete from public.firm where id = '00000000-0000-0000-00a2-000000000001'$$,
  '23503', null,
  'so the firm row cannot be deleted either'
);
update public.firm set company_number = 'ZZPGTAP201X' where id = '00000000-0000-0000-00a2-000000000001';
select is(
  (select count(*)::int from public.do_not_contact where company_number = 'ZZPGTAP201'),
  1,
  'the permanent record does not depend on the firm row'
);
insert into public.firm (id, name, company_number)
values ('00000000-0000-0000-00a2-000000000009', 'Pgtap Made-up Real, found again', 'ZZPGTAP201');
select is(
  (select status from public.firm_status where firm_id = '00000000-0000-0000-00a2-000000000009'),
  'do_not_contact',
  'the same firm found again starts as "do not contact"'
);
select throws_ok(
  $$select public.start_call('00000000-0000-0000-00a2-000000000009', 'pgtap bob', -9001, true,
                             'agreed', true)$$,
  'P0001', 'do_not_contact',
  'and cannot be called'
);
select throws_ok(
  $$update public.firm_status set status = 'new'
    where firm_id = '00000000-0000-0000-00a2-000000000009'$$,
  'P0001', 'do_not_contact is permanent',
  'and its status cannot be changed'
);

-- A simulated call -----------------------------------------------------------------------------
select public.start_call('00000000-0000-0000-00a2-000000000002', 'pgtap ann', -9001, false,
                         'agreed', true);
select public.record_result(
  (select id from public.sales_call where firm_id = '00000000-0000-0000-00a2-000000000002'),
  'pgtap ann', 'do_not_contact'
);
select is(
  (select count(*)::int from public.do_not_contact where company_number = 'ZZPGTAP202'),
  0,
  'a simulated "do not contact" writes no permanent record: nobody asked us to stop'
);
select is(
  (select status || ' ' || status_is_simulated::text from public.firm_status
    where firm_id = '00000000-0000-0000-00a2-000000000002'),
  'do_not_contact true',
  'the status is set and labelled as simulated'
);
select lives_ok(
  $$update public.firm_status set status = 'new', status_is_simulated = false
    where firm_id = '00000000-0000-0000-00a2-000000000002'$$,
  'a simulated "do not contact" status can be put back'
);

-- A simulated "do not contact" answers like a real one ----------------------------------------------
insert into public.firm (id, name, company_number)
values ('00000000-0000-0000-00a2-000000000005', 'Pgtap Made-up Simulated Stop', 'ZZPGTAP205');
select public.start_call('00000000-0000-0000-00a2-000000000005', 'pgtap ann', -9001, false, 'agreed', true);
select public.record_result(
  (select id from public.sales_call where firm_id = '00000000-0000-0000-00a2-000000000005'),
  'pgtap ann', 'do_not_contact'
);
select throws_ok(
  $$select public.start_call('00000000-0000-0000-00a2-000000000005', 'pgtap bob', -9001, true,
                             'agreed', true)$$,
  'P0001', 'do_not_contact',
  'a second press on a firm with a simulated "do not contact" answers do_not_contact, not firm_taken'
);

-- The status row -------------------------------------------------------------------------------
select throws_like(
  $$delete from public.firm_status where firm_id = '00000000-0000-0000-00a2-000000000009'$$,
  'DELETE on firm_status is not allowed%',
  'the status row of a "do not contact" firm cannot be deleted by hand'
);
insert into public.firm (id, name, company_number)
values ('00000000-0000-0000-00a2-000000000006', 'Pgtap Made-up Plain', 'ZZPGTAP206');
select throws_like(
  $$delete from public.firm_status where firm_id = '00000000-0000-0000-00a2-000000000006'$$,
  'DELETE on firm_status is not allowed%',
  'nor the status row of any other firm'
);
delete from public.firm where id = '00000000-0000-0000-00a2-000000000006';
select is(
  (select count(*)::int from public.firm_status where firm_id = '00000000-0000-0000-00a2-000000000006'),
  0,
  'a status row goes together with its firm, when the firm itself is deleted'
);

-- A key that matches later, and a website written another way -------------------------------------
insert into public.do_not_contact (website_domain, firm_name, set_by)
values ('zzpgtap-stop.invalid', 'Pgtap Made-up Stopped Site', 'pgtap');
insert into public.firm (id, name, company_number) values
  ('00000000-0000-0000-00a2-000000000007', 'Pgtap Made-up Website Later', 'ZZPGTAP207');
update public.firm set website_domain = 'zzpgtap-stop.invalid'
 where id = '00000000-0000-0000-00a2-000000000007';
select is(
  (select status from public.firm_status where firm_id = '00000000-0000-0000-00a2-000000000007'),
  'do_not_contact',
  'a firm whose website is learned later shows "do not contact" at once'
);
select is(
  (select from_status || ' ' || to_status || ' ' || event || ' ' || actor from public.status_change
    where firm_id = '00000000-0000-0000-00a2-000000000007'),
  'new do_not_contact matched_do_not_contact_list system',
  'and that change is written to the history'
);
insert into public.firm (id, name, company_number, website_domain) values
  ('00000000-0000-0000-00a2-000000000008', 'Pgtap Made-up Capitals', 'ZZPGTAP208', 'https://WWW.ZZPgtap-Stop.invalid/contact');
select is(
  (select status from public.firm_status where firm_id = '00000000-0000-0000-00a2-000000000008'),
  'do_not_contact',
  'the same website with capital letters, "www." and a path is recognised'
);
select is(
  public.website_key('HTTPS://WWW.Made-Up.Invalid:443/a?b#c') || ' ' || public.website_key(' made-up.invalid. '),
  'made-up.invalid made-up.invalid',
  'one function normalises a website on both sides of the comparison'
);

-- TRUNCATE ---------------------------------------------------------------------------------------
select ok(
  not pg_catalog.has_table_privilege('service_role', 'public.do_not_contact', 'TRUNCATE'),
  'the server role cannot empty do_not_contact with TRUNCATE'
);
select ok(
  not pg_catalog.has_table_privilege('service_role', 'public.status_change', 'TRUNCATE')
  and not pg_catalog.has_table_privilege('service_role', 'public.firm_profile_snapshot', 'TRUNCATE')
  and not pg_catalog.has_table_privilege('service_role', 'public.sales_call', 'TRUNCATE')
  and not pg_catalog.has_table_privilege('service_role', 'public.script_version', 'TRUNCATE'),
  'the server role cannot empty the status history, the first-contact profiles, the calls or the script versions with TRUNCATE'
);
select throws_ok(
  $$truncate public.do_not_contact$$,
  'P0001', 'TRUNCATE on do_not_contact is not allowed: this record is permanent',
  'the owner of the table cannot TRUNCATE it either'
);
select throws_ok(
  $$truncate public.status_change, public.firm_profile_snapshot$$,
  'P0001', null,
  'nor the status history and the first-contact profiles'
);

select * from finish();
rollback;
