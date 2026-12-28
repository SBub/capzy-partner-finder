-- One live call per firm and per practice. The table refuses a second open call for a firm
-- (unique index), and start_call refuses a second person on the same firm or on a sister company of
-- the same practice, also after a "no answer" today or once a sister has a call back.
--
-- Fixture, all made-up and rolled back at the end:
--   firms    alone ...0a1-...01; sisters of practice 'zzpgtap-practice-1' ...02 and ...03;
--            sisters of practice 'zzpgtap-practice-2' ...04 and ...05
--   script   version -9001 on the line 'pgtap' (never the team's script: its numbers are positive)
begin;
select plan(22);

insert into public.script_version (version, content, approved_by, line)
values (-9001, '{}'::jsonb, 'pgtap', 'pgtap');
insert into public.firm (id, name, company_number, practice_key) values
  ('00000000-0000-0000-00a1-000000000001', 'Pgtap Made-up Alone', 'ZZPGTAP101', null),
  ('00000000-0000-0000-00a1-000000000002', 'Pgtap Made-up Sister A', 'ZZPGTAP102', 'zzpgtap-practice-1'),
  ('00000000-0000-0000-00a1-000000000003', 'Pgtap Made-up Sister B', 'ZZPGTAP103', 'zzpgtap-practice-1'),
  ('00000000-0000-0000-00a1-000000000004', 'Pgtap Made-up Sister C', 'ZZPGTAP104', 'zzpgtap-practice-2'),
  ('00000000-0000-0000-00a1-000000000005', 'Pgtap Made-up Sister D', 'ZZPGTAP105', 'zzpgtap-practice-2');

select is(
  (select count(*)::int from public.firm_status
    where firm_id::text like '00000000-0000-0000-00a1-%' and status = 'new'),
  5,
  'every new firm gets its status row, "new"'
);

-- The table itself -----------------------------------------------------------------------------
select lives_ok(
  $$insert into public.sales_call (firm_id, actor, script_version, number_checked, recording)
    values ('00000000-0000-0000-00a1-000000000001', 'pgtap ann', -9001, true, 'agreed')$$,
  'a first open call for a firm is saved'
);
select throws_ok(
  $$insert into public.sales_call (firm_id, actor, script_version, number_checked, recording)
    values ('00000000-0000-0000-00a1-000000000001', 'pgtap bob', -9001, true, 'agreed')$$,
  '23505', null,
  'a second open call for the same firm is refused by the table'
);
select throws_ok(
  $$update public.sales_call set ended_at = now()
    where firm_id = '00000000-0000-0000-00a1-000000000001'$$,
  '23514', null,
  'a call cannot be ended without a result'
);
select throws_ok(
  $$update public.sales_call set result = 'joined'
    where firm_id = '00000000-0000-0000-00a1-000000000001'$$,
  '23514', null,
  'a call cannot have a result while it is still open'
);
select lives_ok(
  $$update public.sales_call set ended_at = now(), result = 'no_answer'
    where firm_id = '00000000-0000-0000-00a1-000000000001'$$,
  'a call is ended together with its result'
);
select lives_ok(
  $$insert into public.sales_call (firm_id, actor, script_version, number_checked, recording)
    values ('00000000-0000-0000-00a1-000000000001', 'pgtap bob', -9001, true, 'agreed')$$,
  'after the first call ended, the firm can have one open call again'
);
-- A call is never deleted (see call_records.test.sql), so the open one is closed the way start_call
-- closes an abandoned call. These direct inserts wrote no history, so the firm is still "new".
update public.sales_call set ended_at = now(), result = 'not_recorded'
 where firm_id = '00000000-0000-0000-00a1-000000000001' and ended_at is null;

-- start_call on one firm -----------------------------------------------------------------------
select lives_ok(
  $$select public.start_call('00000000-0000-0000-00a1-000000000001', 'pgtap ann', -9001, true,
                             'agreed', true)$$,
  'the first person gets the firm'
);
select throws_ok(
  $$select public.start_call('00000000-0000-0000-00a1-000000000001', 'pgtap bob', -9001, true,
                             'agreed', true)$$,
  'P0001', 'firm_taken',
  'a second person on the same firm is refused: firm_taken'
);
select is(
  public.start_call('00000000-0000-0000-00a1-000000000001', 'pgtap ann', -9001, true, 'agreed', true),
  (select id from public.sales_call
    where firm_id = '00000000-0000-0000-00a1-000000000001' and ended_at is null),
  'the same person pressing Call again gets their own open call back: the same id'
);
select is(
  (select count(*)::int from public.sales_call
    where firm_id = '00000000-0000-0000-00a1-000000000001' and actor = 'pgtap ann' and ended_at is null),
  1,
  'no second call was opened for them'
);
select is(
  (select count(*)::int from public.status_change
    where firm_id = '00000000-0000-0000-00a1-000000000001' and event = 'call_closed_without_result')
  + (select count(*)::int from public.firm_status
      where firm_id = '00000000-0000-0000-00a1-000000000001' and notes_missing),
  0,
  'nothing was closed as "not recorded" and the firm is not flagged "notes missing"'
);

-- start_call on a practice ---------------------------------------------------------------------
select lives_ok(
  $$select public.start_call('00000000-0000-0000-00a1-000000000002', 'pgtap ann', -9001, true,
                             'agreed', true)$$,
  'the first person gets sister A'
);
select throws_ok(
  $$select public.start_call('00000000-0000-0000-00a1-000000000003', 'pgtap bob', -9001, true,
                             'agreed', true)$$,
  'P0001', 'firm_taken',
  'a second person on sister B of the same practice is refused: firm_taken'
);
select is(
  (select count(*)::int from public.sales_call c
    join public.firm f on f.id = c.firm_id
    where f.practice_key = 'zzpgtap-practice-1' and c.ended_at is null),
  1,
  'the practice has exactly one open call'
);

select public.record_result(
  (select id from public.sales_call
    where firm_id = '00000000-0000-0000-00a1-000000000002' and ended_at is null),
  'pgtap ann', 'no_answer'
);
select throws_ok(
  $$select public.start_call('00000000-0000-0000-00a1-000000000003', 'pgtap bob', -9001, true,
                             'agreed', true)$$,
  'P0001', 'called_today',
  'after "no answer" on sister A, sister B cannot be called the same day: called_today'
);

select public.start_call('00000000-0000-0000-00a1-000000000004', 'pgtap ann', -9001, true, 'agreed',
                         true);
select public.record_result(
  (select id from public.sales_call
    where firm_id = '00000000-0000-0000-00a1-000000000004' and ended_at is null),
  'pgtap ann', 'call_back', now() + interval '2 days'
);
select throws_ok(
  $$select public.start_call('00000000-0000-0000-00a1-000000000005', 'pgtap bob', -9001, true,
                             'agreed', true)$$,
  'P0001', 'practice_already_contacted',
  'a sister with a call back speaks for the practice: practice_already_contacted'
);
select throws_ok(
  $$select public.record_result(
      (select id from public.sales_call where firm_id = '00000000-0000-0000-00a1-000000000004'),
      'pgtap ann', 'joined')$$,
  'P0001', 'result_already_saved',
  'the result of a call is saved once'
);

-- Sisters the app has not given a key yet -------------------------------------------------------
-- Same office address and a shared director, as a search saves them; firm.practice_key is empty.
insert into public.firm (id, name, company_number) values
  ('00000000-0000-0000-00a1-000000000006', 'Pgtap Made-up Unkeyed A', 'ZZPGTAP106'),
  ('00000000-0000-0000-00a1-000000000007', 'Pgtap Made-up Unkeyed B', 'ZZPGTAP107'),
  ('00000000-0000-0000-00a1-000000000008', 'Pgtap Made-up Same Address Only', 'ZZPGTAP108');
insert into public.firm_office (firm_id, postcode, address_key, source)
select id, 'ZZPGTAP', 'zzpgtap|1 made-up street', 'companies_house' from public.firm
 where company_number in ('ZZPGTAP106', 'ZZPGTAP107', 'ZZPGTAP108');
insert into public.fact (firm_id, key, status, value, source, source_url, fetched_at) values
  ('00000000-0000-0000-00a1-000000000006', 'ch.officers', 'found',
   '[{"name": "PGTAPSON, Ann Made-up", "role": "director"}]'::jsonb, 'companies_house', 'https://pgtap.invalid/a', now()),
  ('00000000-0000-0000-00a1-000000000007', 'ch.owners', 'found',
   '[{"name": "Mrs Ann Made-Up Pgtapson", "kind": "individual-person-with-significant-control"}]'::jsonb,
   'companies_house', 'https://pgtap.invalid/b', now()),
  ('00000000-0000-0000-00a1-000000000008', 'ch.officers', 'found',
   '[{"name": "OTHERSON, Bob Made-up", "role": "director"},
     {"name": "PGTAPSON ANN MADE-UP LTD", "role": "corporate-director"}]'::jsonb,
   'companies_house', 'https://pgtap.invalid/c', now());
select results_eq(
  $$select x from public.practice_firms('00000000-0000-0000-00a1-000000000007') x order by 1$$,
  $$values ('00000000-0000-0000-00a1-000000000006'::uuid), ('00000000-0000-0000-00a1-000000000007'::uuid)$$,
  'the database works the practice out itself: same address and a shared person, no saved key'
);
select lives_ok(
  $$select public.start_call('00000000-0000-0000-00a1-000000000006', 'pgtap ann', -9001, true,
                             'agreed', true)$$,
  'the first person gets unkeyed sister A'
);
select throws_ok(
  $$select public.start_call('00000000-0000-0000-00a1-000000000007', 'pgtap bob', -9001, true,
                             'agreed', true)$$,
  'P0001', 'firm_taken',
  'a second person on unkeyed sister B is refused: firm_taken'
);
select lives_ok(
  $$select public.start_call('00000000-0000-0000-00a1-000000000008', 'pgtap bob', -9001, true,
                             'agreed', true)$$,
  'a firm that only shares the address (no shared person, a company as director) is its own practice'
);

select * from finish();
rollback;
