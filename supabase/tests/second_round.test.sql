-- The guarantees added after the second audit round, as schema checks.
-- Everything is made-up (ZZPGTAP...) and rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;
select plan(28);

insert into public.script_version (version, line, content, change_summary, approved_by)
values (-9101, 'pgtap-r2', '{"steps": [], "doubts": []}'::jsonb, 'pgtap', 'starting version');
insert into public.firm (id, name, company_number, website_domain, size_label) values
  ('00000000-0000-0000-00b2-000000000001', 'Pgtap Round Two One', 'ZZPGTAP901', 'zzpgtap-r2-one.example', 'solo'),
  ('00000000-0000-0000-00b2-000000000002', 'Pgtap Round Two Two', 'ZZPGTAP902', 'WWW.zzpgtap-r2-one.example', 'solo'),
  ('00000000-0000-0000-00b2-000000000003', 'Pgtap Round Two Three', 'ZZPGTAP903', null, 'larger_firm'),
  ('00000000-0000-0000-00b2-000000000004', 'Pgtap Round Two Four', 'ZZPGTAP904', null, 'small_team'),
  ('00000000-0000-0000-00b2-000000000005', 'Pgtap Round Two Five', 'ZZPGTAP905', null, 'solo');

-- 1. The app's role cannot invent records -------------------------------------------------------
set local role service_role;
select throws_ok(
  $$insert into public.sales_call (firm_id, actor, script_version, number_checked, recording, is_simulated, started_at, ended_at, result)
    values ('00000000-0000-0000-00b2-000000000001', 'pgtap forger', -9101, true, 'agreed', false, now() - interval '10 days', now() - interval '10 days', 'joined')$$,
  '42501', 'permission denied for table sales_call', 'the app''s role cannot write a call directly');
select throws_ok(
  $$insert into public.status_change (firm_id, from_status, to_status, event, actor) values ('00000000-0000-0000-00b2-000000000001', 'new', 'joined', 'result_saved', 'pgtap forger')$$,
  '42501', 'permission denied for table status_change', 'nor a history row');
select throws_ok(
  $$update public.firm_status set status = 'joined' where firm_id = '00000000-0000-0000-00b2-000000000001'$$,
  '42501', 'permission denied for table firm_status', 'nor a status');
select throws_ok(
  $$insert into public.script_version (version, line, content, change_summary, approved_by) values (-9102, 'pgtap-direct', '{}'::jsonb, 'x', 'nobody')$$,
  '42501', 'permission denied for table script_version', 'nor a script version');
select throws_ok(
  $$delete from public.firm_group$$,
  '42501', 'permission denied for table firm_group', 'nor delete a list');
select lives_ok(
  $$select public.start_call('00000000-0000-0000-00b2-000000000005', 'pgtap ann', -9101, true, 'not_asked', true)$$,
  'and it can still start a call through the function');
reset role;

-- 2. Saved pages and quotes ---------------------------------------------------------------------
insert into public.page_snapshot (id, firm_id, url, content_text, content_hash) values
  ('00000000-0000-0000-00b2-0000000000a1', '00000000-0000-0000-00b2-000000000001', 'https://zzpgtap-r2-one.example/', 'We are a made-up practice. We help builders.', 'pgtap');
insert into public.fact (firm_id, key, status, value, source, source_url, quote, page_snapshot_id, fetched_at)
values ('00000000-0000-0000-00b2-000000000001', 'web.is_accounting_practice', 'found', 'true'::jsonb, 'website', 'https://zzpgtap-r2-one.example/', 'We are a made-up practice.', '00000000-0000-0000-00b2-0000000000a1', now());
select throws_like(
  $$update public.page_snapshot set content_text = 'Other words.' where id = '00000000-0000-0000-00b2-0000000000a1'$$,
  '%saved_page_is_permanent%', 'the text of a saved page cannot change');
select throws_like(
  $$update public.page_snapshot set url = 'https://elsewhere.example/' where id = '00000000-0000-0000-00b2-0000000000a1'$$,
  '%saved_page_is_permanent%', 'nor its address');
select throws_like(
  $$update public.page_snapshot set firm_id = '00000000-0000-0000-00b2-000000000004' where id = '00000000-0000-0000-00b2-0000000000a1';
    set constraints all immediate$$,
  '%saved_page_is_quoted%', 'a saved page cannot move to another firm while a fact of the first firm quotes it');
select throws_like(
  $$insert into public.fact (firm_id, key, status, value, source, source_url, quote, page_snapshot_id, fetched_at)
    values ('00000000-0000-0000-00b2-000000000001', 'web.sectors', 'found',
            '[{"sector": "construction", "quote": "We help builders.", "page_snapshot_id": "00000000-0000-0000-00b2-0000000000a1"}, {"sector": "retail"}]'::jsonb,
            'website', 'https://zzpgtap-r2-one.example/', 'We help builders.', '00000000-0000-0000-00b2-0000000000a1', now())$$,
  '%quote_required%', 'every entry of a list-valued website fact needs its own quote');
select throws_like(
  $$insert into public.fact (firm_id, key, status, value, source, source_url, quote, page_snapshot_id, fetched_at)
    values ('00000000-0000-0000-00b2-000000000001', 'web.zzpgtap_short', 'found', 'true'::jsonb, 'website', 'https://zzpgtap-r2-one.example/', 'e', '00000000-0000-0000-00b2-0000000000a1', now())$$,
  '%quote_too_short%', 'a quote of one letter proves nothing');

select public.save_website_facts('00000000-0000-0000-00b2-000000000001',
  '[{"key": "web.accountant_count", "status": "found", "value": 3, "is_estimate": true, "source_url": "https://zzpgtap-r2-one.example/",
     "quote": "We help builders.", "page_snapshot_id": "00000000-0000-0000-00b2-0000000000a1", "fetched_at": "2000-01-01T00:00:00Z"}]'::jsonb, 'small_team');
select is(
  (select is_estimate from public.fact where firm_id = '00000000-0000-0000-00b2-000000000001' and key = 'web.accountant_count' and superseded_at is null),
  true, 'a count the quote does not print is kept as an estimate when the app says so');

-- 3. Do not contact -----------------------------------------------------------------------------
select is(
  (select string_agg(coalesce(public.website_key(x), '(null)'), ' ') from unnest(array['//zzpgtap.example/x', 'https://name:word@zzpgtap.example/', 'zzpgtap.example./', '//']) x),
  'zzpgtap.example zzpgtap.example zzpgtap.example (null)',
  'website_key reads "//site", "name:word@site" and "site./", and gives nothing for an empty site');
insert into public.do_not_contact (website_domain, firm_name, set_by) values ('zzpgtap-r2-one.example', 'Pgtap', 'pgtap');
select is(
  (select string_agg(status, ',' order by firm_id) from public.firm_status
    where firm_id in ('00000000-0000-0000-00b2-000000000001', '00000000-0000-0000-00b2-000000000002')),
  'do_not_contact,do_not_contact',
  'a new do-not-contact record marks every firm it matches at once, also one written with capitals and www.');
select is(
  (select count(*)::int from public.status_change where event = 'matched_do_not_contact_list' and actor = 'system'
      and firm_id in ('00000000-0000-0000-00b2-000000000001', '00000000-0000-0000-00b2-000000000002')),
  2, 'and writes one history row for each');

-- 4. Lists --------------------------------------------------------------------------------------
insert into public.list_rules_version (version, settings, change_summary, approved_by)
values (9101, '{}'::jsonb, 'pgtap', 'pgtap') on conflict (version) do nothing;
select throws_like(
  $$select public.create_group('zzpgtap-r2', 1, 9101, 'pgtap', null,
     '[{"firm_id": "00000000-0000-0000-00b2-000000000003", "position": 1, "slot": "small_team", "reason": "made-up"}]'::jsonb)$$,
  '%member_not_allowed%larger firm%', 'a larger firm cannot be saved in a list as a small team');
select throws_like(
  $$select public.create_group('zzpgtap-r2', 1, 9101, 'pgtap', null,
     '[{"firm_id": "00000000-0000-0000-00b2-000000000004", "position": 1, "slot": "larger_firm", "reason": "made-up"}]'::jsonb)$$,
  '%member_not_allowed%', 'and a small team cannot be saved as a larger firm');
select lives_ok(
  $$select public.create_group('zzpgtap-r2', 1, 9101, 'pgtap', null,
     '[{"firm_id": "00000000-0000-0000-00b2-000000000003", "position": 1, "slot": "larger_firm", "reason": "made-up"},
       {"firm_id": "00000000-0000-0000-00b2-000000000004", "position": 2, "slot": "small_team", "reason": "made-up"}]'::jsonb)$$,
  'each saved as what it is, both take a place');

-- 5. Learning -----------------------------------------------------------------------------------
select is(
  (public.claim_simulation_run((select id from public.firm_group where city_key = 'zzpgtap-r2'), 'pgtap lead one', 60) ->> 'held')::boolean,
  true, 'the first lead takes the run of a list');
select is(
  public.claim_simulation_run((select id from public.firm_group where city_key = 'zzpgtap-r2'), 'pgtap lead two', 60) ->> 'run_by',
  'pgtap lead one', 'a second lead is told who holds it');
select is(
  (public.claim_simulation_run((select id from public.firm_group where city_key = 'zzpgtap-r2'), 'pgtap lead one', 60) ->> 'held')::boolean,
  true, 'the holder renews it');
update public.simulation_run set expires_at = now() - interval '1 second' where run_by = 'pgtap lead one';
select is(
  (public.claim_simulation_run((select id from public.firm_group where city_key = 'zzpgtap-r2'), 'pgtap lead two', 60) ->> 'held')::boolean,
  true, 'a run that stopped renewing can be continued by someone else after the expiry');

select is(
  public.receive_transcript('zzpgtap-r2-early', (select id from public.sales_call where firm_id = '00000000-0000-0000-00b2-000000000005'),
    'pgtap', now(), '[{"speaker": "Accountant", "text": "I am not sure I am allowed."}]'::jsonb) ->> 'reason',
  'recording_not_answered', 'a transcript that comes before the recording answer is turned away');
select public.set_recording((select id from public.sales_call where firm_id = '00000000-0000-0000-00b2-000000000005'), 'pgtap ann', 'agreed');
select is(
  public.receive_transcript('zzpgtap-r2-early', (select id from public.sales_call where firm_id = '00000000-0000-0000-00b2-000000000005'),
    'pgtap', now(), '[{"speaker": "Salesperson", "text": "We do the paperwork."}, {"speaker": "Accountant", "text": "I am not sure I am allowed."}]'::jsonb) ->> 'status',
  'stored', 'and the same delivery is taken when it is sent again after "agreed"');
select is(
  (select (public.receive_transcript('zzpgtap-r2-unknown', gen_random_uuid(), 'pgtap', now(), '[{"speaker": "a", "text": "b"}]'::jsonb) ->> 'reason')
          || ' ' || (select count(*) from public.transcript_event where event_id = 'zzpgtap-r2-unknown')),
  'unknown_call 0', 'a delivery for a call nobody knows is answered and not stored');
select throws_like(
  $$select public.save_analysis((select id from public.sales_call where firm_id = '00000000-0000-0000-00b2-000000000005'),
     '[{"doubt_type": "commission_allowed", "quote": "words nobody said", "line_index": 2, "after_step": null, "answered": false}]'::jsonb, 0, 'pgtap')$$,
  '%doubt_quote_not_in_transcript%', 'an analysis whose quote is not in the accountant''s line is refused');
select throws_ok(
  $$select public.save_analysis((select id from public.sales_call where firm_id = '00000000-0000-0000-00b2-000000000005'),
     '[{"doubt_type": "free_money_for_all", "quote": "I am not sure", "line_index": 2, "after_step": null, "answered": false}]'::jsonb, 0, 'pgtap')$$,
  '23514', null, 'and so is a doubt type outside the list');

insert into public.script_version (version, line, content, change_summary, base_version, approved_by)
values (-9100, 'pgtap-r2', '{"steps": []}'::jsonb, 'pgtap next', -9101, 'code change');
select throws_like(
  $$insert into public.script_proposal (script_version, doubt_type, step_id, action, proposed_lines, wording_source, reason,
      calls_raised, calls_analysed, simulated_calls_raised, simulated_calls_analysed, threshold)
    values (-9101, 'other_broker', 'offer', 'add_line', '["made-up"]'::jsonb, 'approved_answer', 'pgtap', 3, 3, 3, 3, 3)$$,
  '%script_changed%', 'an open suggestion cannot be written for a version that has been replaced');

select * from finish();
rollback;
