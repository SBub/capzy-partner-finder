-- The call and the script version it was made with are permanent records. The tables refuse a
-- rewrite or a delete from any writer; the only door is the simulation reset, for simulated rows.
--
-- Fixture, all made-up and rolled back at the end:
--   firms    ...0a7-...01 (a finished call), ...02 (an open call)
--   script   versions -9001 (used by calls), -9002 (approved by a person, unused),
--            -9003 (a starting version nobody used yet) on the line 'pgtap'
begin;
select plan(34);

insert into public.script_version (version, content, approved_by, line) values
  (-9001, '{"steps": []}'::jsonb, 'starting version', 'pgtap'),
  (-9002, '{"steps": []}'::jsonb, 'pgtap ann', 'pgtap'),
  (-9003, '{"steps": []}'::jsonb, 'starting version', 'pgtap3');
insert into public.firm (id, name, company_number) values
  ('00000000-0000-0000-00a7-000000000001', 'Pgtap Made-up Finished', 'ZZPGTAP701'),
  ('00000000-0000-0000-00a7-000000000002', 'Pgtap Made-up Open', 'ZZPGTAP702');
select public.start_call('00000000-0000-0000-00a7-000000000001', 'pgtap ann', -9001, true, 'agreed', true);
select public.record_result(
  (select id from public.sales_call where firm_id = '00000000-0000-0000-00a7-000000000001'),
  'pgtap ann', 'not_interested');
select public.start_call('00000000-0000-0000-00a7-000000000002', 'pgtap ann', -9001, true, 'agreed', false);

-- A finished call ------------------------------------------------------------------------------
select throws_like(
  $$update public.sales_call set result = 'joined'
    where firm_id = '00000000-0000-0000-00a7-000000000001'$$,
  '%this call is closed%',
  'the result of a finished call cannot be rewritten'
);
select throws_like(
  $$update public.sales_call set started_at = now() - interval '1 day', ended_at = now()
    where firm_id = '00000000-0000-0000-00a7-000000000001'$$,
  '%this call is closed%',
  'nor its start and end time'
);
select throws_like(
  $$update public.sales_call set notes = '{"text": "changed later"}'::jsonb
    where firm_id = '00000000-0000-0000-00a7-000000000001'$$,
  '%this call is closed%',
  'nor its notes'
);
select throws_ok(
  $$delete from public.sales_call where firm_id = '00000000-0000-0000-00a7-000000000001'$$,
  'P0001', 'DELETE on sales_call is not allowed: a call is a permanent record',
  'a finished call cannot be deleted, simulated or not'
);
set local role service_role;
select throws_ok(
  $$delete from public.sales_call where firm_id = '00000000-0000-0000-00a7-000000000001'$$,
  '42501', 'permission denied for table sales_call',
  'the server role cannot delete it either: it has no right to write the table at all'
);
reset role;

-- An open call ---------------------------------------------------------------------------------
select throws_like(
  $$update public.sales_call set actor = 'pgtap bob'
    where firm_id = '00000000-0000-0000-00a7-000000000002'$$,
  '%are permanent%',
  'who made an open call cannot be changed'
);
select throws_like(
  $$update public.sales_call set firm_id = '00000000-0000-0000-00a7-000000000001'
    where firm_id = '00000000-0000-0000-00a7-000000000002'$$,
  '%are permanent%',
  'nor the firm'
);
select throws_like(
  $$update public.sales_call set script_version = -9002, started_at = now() - interval '1 hour',
           recording = 'refused'
    where firm_id = '00000000-0000-0000-00a7-000000000002'$$,
  '%are permanent%',
  'nor the script version, the start time or the recording answer'
);
select throws_like(
  $$update public.sales_call set is_simulated = true
    where firm_id = '00000000-0000-0000-00a7-000000000002'$$,
  '%are permanent%',
  'a real call cannot be relabelled as simulated'
);
select throws_ok(
  $$delete from public.sales_call where firm_id = '00000000-0000-0000-00a7-000000000002'$$,
  'P0001', 'DELETE on sales_call is not allowed: a call is a permanent record',
  'an open call cannot be deleted'
);
select lives_ok(
  $$select public.record_result(
      (select id from public.sales_call where firm_id = '00000000-0000-0000-00a7-000000000002'),
      'pgtap ann', 'no_answer')$$,
  'the result and the end time of an open call can be filled in, once'
);

-- The recording answer, given during the call ----------------------------------------------------
insert into public.firm (id, name, company_number) values
  ('00000000-0000-0000-00a7-000000000003', 'Pgtap Made-up Not Asked', 'ZZPGTAP703'),
  ('00000000-0000-0000-00a7-000000000004', 'Pgtap Made-up Closed Unasked', 'ZZPGTAP704');
select public.start_call('00000000-0000-0000-00a7-000000000003', 'pgtap ann', -9001, true, 'not_asked', true);
select throws_ok(
  $$select public.set_recording(
      (select id from public.sales_call where firm_id = '00000000-0000-0000-00a7-000000000003'),
      'pgtap bob', 'agreed')$$,
  'P0001', 'not_your_call',
  'someone else cannot answer the recording question of a call'
);
select lives_ok(
  $$select public.set_recording(
      (select id from public.sales_call where firm_id = '00000000-0000-0000-00a7-000000000003'),
      'pgtap ann', 'agreed')$$,
  'the person who holds the call saves the answer'
);
select throws_like(
  $$update public.sales_call set recording = 'not_asked'
    where firm_id = '00000000-0000-0000-00a7-000000000003'$$,
  '%recording answer is permanent%',
  'an answer that was given cannot be taken back by any writer'
);
select lives_ok(
  $$select public.set_recording(
      (select id from public.sales_call where firm_id = '00000000-0000-0000-00a7-000000000003'),
      'pgtap ann', 'agreed')$$,
  'the same answer again changes nothing and raises nothing'
);
select throws_ok(
  $$select public.set_recording(
      (select id from public.sales_call where firm_id = '00000000-0000-0000-00a7-000000000003'),
      'pgtap ann', 'refused')$$,
  'P0001', 'recording_already_answered',
  'a different answer afterwards is refused'
);
select results_eq(
  $$select event, detail, actor from public.status_change
    where firm_id = '00000000-0000-0000-00a7-000000000003' and event = 'recording_answered'$$,
  $$values ('recording_answered', 'agreed', 'pgtap ann')$$,
  'the answer is in the history, once'
);
select public.start_call('00000000-0000-0000-00a7-000000000004', 'pgtap ann', -9001, true, 'not_asked', true);
select public.record_result(
  (select id from public.sales_call where firm_id = '00000000-0000-0000-00a7-000000000004'),
  'pgtap ann', 'not_interested');
select throws_ok(
  $$select public.set_recording(
      (select id from public.sales_call where firm_id = '00000000-0000-0000-00a7-000000000004'),
      'pgtap ann', 'agreed')$$,
  'P0001', 'call_closed',
  'after the call is closed the question can no longer be answered'
);
select is(
  (select notes_missing from public.firm_status where firm_id = '00000000-0000-0000-00a7-000000000004'),
  true,
  'a call closed without the question asked counts as not recorded: notes are missing'
);
select is(
  public.receive_transcript('zzpgtap-event-704',
    (select id from public.sales_call where firm_id = '00000000-0000-0000-00a7-000000000004'),
    'pgtap', now(), '[{"speaker": "a", "text": "made-up"}]'::jsonb) ->> 'reason',
  'recording_refused',
  'and no transcript is accepted for it'
);

-- Script versions ------------------------------------------------------------------------------
select throws_like(
  $$update public.script_version set content = '{"steps": [{"id": "x"}]}'::jsonb where version = -9001$$,
  '%calls were made with version -9001%',
  'the text of a version that calls were made with cannot change'
);
select throws_like(
  $$update public.script_version set content = '{"steps": [{"id": "x"}]}'::jsonb where version = -9002$$,
  '%approved by a person%',
  'the text of a version approved by a person cannot change, used or not'
);
select throws_like(
  $$update public.script_version set approved_by = 'pgtap bob' where version = -9003$$,
  '%only the wording%',
  'who approved a version cannot change'
);
select throws_ok(
  $$delete from public.script_version where version = -9003$$,
  'P0001', 'DELETE on script_version is not allowed: a script version is a permanent record',
  'a version cannot be deleted'
);
select is(
  public.correct_starting_script(-9003, '{"steps": [{"id": "corrected"}]}'::jsonb, 'corrected'),
  true,
  'the starting version can be corrected before its first use'
);
select is(
  (select content #>> '{steps,0,id}' from public.script_version where version = -9003),
  'corrected',
  'and the corrected wording is saved'
);
select is(
  public.correct_starting_script(-9001, '{"steps": [{"id": "corrected"}]}'::jsonb, 'corrected'),
  false,
  'a starting version that calls were made with is not corrected: the answer is "no"'
);
select is(
  public.correct_starting_script(-9002, '{"steps": [{"id": "corrected"}]}'::jsonb, 'corrected'),
  false,
  'a version approved by a person is not corrected either'
);

-- A new version closes the open suggestions of the older versions ------------------------------
insert into public.script_version (version, line, content, change_summary, approved_by)
values (-9010, 'pgtap-supersede', '{"steps": []}'::jsonb, 'pgtap', 'starting version');
insert into public.script_proposal (id, script_version, doubt_type, step_id, action, proposed_lines, wording_source, reason,
  calls_raised, calls_analysed, simulated_calls_raised, simulated_calls_analysed, threshold)
values ('00000000-0000-0000-00a7-0000000000f1', -9010, 'pgtap_doubt', 'offer', 'add_line', '["made-up"]'::jsonb, 'model', 'pgtap', 1, 1, 0, 0, 1);
insert into public.script_version (version, line, content, change_summary, base_version, approved_by)
values (-9009, 'pgtap-supersede', '{"steps": []}'::jsonb, 'pgtap next', -9010, 'code change');
select is(
  (select status from public.script_proposal where id = '00000000-0000-0000-00a7-0000000000f1'),
  'superseded',
  'a new version, however it starts, closes the open suggestions of the older version in the same step'
);
select matches(
  (select decision_reason from public.script_proposal where id = '00000000-0000-0000-00a7-0000000000f1'),
  'Version -9009 replaced',
  'and says which version replaced it'
);

-- The script text changed in the code after calls used the stored version ----------------------
insert into public.script_version (version, content, change_summary, approved_by)
values (1, '{"steps": []}'::jsonb, 'pgtap', 'starting version') on conflict (version) do nothing;
select public.latest_script_version('main') as latest_before \gset
select is(
  public.start_script_version_from_code(:latest_before, '{"steps": [{"id": "from-code"}]}'::jsonb, 'pgtap code change'),
  :latest_before + 1,
  'a change of the script in the code becomes the next version'
);
select is(
  (select approved_by || ' ' || base_version from public.script_version where version = :latest_before + 1),
  'code change ' || :latest_before,
  'recorded as a code change built on the version before, not as a starting version or a person'
);
select is(
  public.start_script_version_from_code(:latest_before, '{"steps": [{"id": "again"}]}'::jsonb, 'pgtap again'),
  :latest_before + 1,
  'asked again from the old version, it adds nothing and answers with the version in use'
);
select is(
  (select count(*)::int from public.script_proposal p join public.script_version v on v.version = p.script_version
    where p.status = 'open' and v.line = 'main' and v.version <= :latest_before),
  0,
  'no open suggestion is left on an older version of the real line'
);

select * from finish();
rollback;
