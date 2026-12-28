-- Background work: what is owed is recorded with its cause, listed in one place, and never lost or doubled.
-- Fixture, all made-up and rolled back at the end: two script lines, 'pgtap-work' (version -9601) and
-- 'pgtap-other' (version -9602), and calls ...c1 to ...c8 of eight firms; ...c8 is on the other line.
begin;
select plan(50);

insert into public.script_version (version, line, content, approved_by) values
  (-9601, 'pgtap-work', '{"steps": []}'::jsonb, 'starting version'),
  (-9602, 'pgtap-other', '{"steps": []}'::jsonb, 'starting version');

create function pg_temp.id(n int) returns uuid language sql as $$ select ('00000000-0000-0000-00a9-0000000000c' || n)::uuid $$;
insert into public.firm (id, name, company_number, size_label)
select ('00000000-0000-0000-00a9-0000000000b' || n)::uuid, 'Pgtap Work ' || n, 'ZZPGTAP96' || n, 'solo' from generate_series(1, 8) n;
insert into public.sales_call (id, firm_id, actor, script_version, number_checked, recording, is_simulated)
select pg_temp.id(n), ('00000000-0000-0000-00a9-0000000000b' || n)::uuid, 'pgtap ann',
       case n when 8 then -9602 else -9601 end, true, case n when 3 then 'refused' when 4 then 'not_asked' else 'agreed' end, true
  from generate_series(1, 8) n;

create function pg_temp.lines(says text) returns jsonb language sql as
  $$ select jsonb_build_array(jsonb_build_object('speaker', 'Accountant', 'text', says)) $$;
create function pg_temp.deliver(event text, n int, says text) returns jsonb language sql as
  $$ select public.receive_transcript('test-pgtap-' || event, pg_temp.id(n), 'pgtap', now(), pg_temp.lines(says)) $$;
create function pg_temp.analyse(n int) returns boolean language sql as
  $$ select public.save_analysis(pg_temp.id(n), '[]'::jsonb, 0, 'pgtap') $$;
create function pg_temp.transcript_event_id(n int) returns text language sql as
  $$ select event_id from public.due_work('any', pg_temp.id(n)) where kind = 'analyse' $$;
create function pg_temp.open_check() returns uuid language sql as
  $$ select id from public.suggestion_check where script_version = -9601 and done_at is null $$;
create function pg_temp.check_event_id() returns text language sql as
  $$ select event_id from public.due_work('any', pg_temp.open_check()) $$;

-- The same content -----------------------------------------------------------------------------
select is(pg_temp.deliver('a', 1, 'Made-up words.') ->> 'status', 'stored', 'a transcript is stored');
select is(pg_temp.deliver('b', 1, 'Made-up words.'),
  '{"status": "duplicate", "first_outcome": "stored", "reason": "same_content"}'::jsonb,
  'the same content under another delivery id is a duplicate');
select is(pg_temp.deliver('b', 1, 'Made-up words.'),
  '{"status": "duplicate", "first_outcome": "rejected", "reason": "same_content"}'::jsonb,
  'and that second delivery is remembered with its reason');
select is((select count(*)::int from public.call_transcript where call_id = pg_temp.id(1)), 1, 'there is one transcript');
select is(pg_temp.deliver('c', 1, 'Other words.') ->> 'reason', 'call_already_has_transcript',
  'other words for the same call are still refused');
select is(pg_temp.deliver('d', 2, 'Made-up words.') ->> 'status', 'stored', 'the same words on another call are stored');
select is(pg_temp.deliver('e', 3, 'Made-up words.') ->> 'reason', 'recording_refused',
  'known content does not get past a refused recording');
select is(pg_temp.deliver('f', 4, 'Made-up words.') ->> 'reason', 'recording_not_answered',
  'nor past an unanswered recording question');
-- A stored transcript of a refused call cannot come about through the function: written by the owner.
insert into public.transcript_event (event_id, call_id, source, outcome) values ('test-pgtap-owner', pg_temp.id(3), 'pgtap', 'stored');
insert into public.call_transcript (call_id, event_id, source, is_simulated, lines, line_count, delete_after, status, content_hash)
values (pg_temp.id(3), 'test-pgtap-owner', 'pgtap', true, pg_temp.lines('Made-up words.'), 1, now() + interval '1 day', 'analysed',
        encode(sha256(convert_to(pg_temp.id(3)::text || ':' || pg_temp.lines('Made-up words.')::text, 'UTF8')), 'hex'));
select is(pg_temp.deliver('g', 3, 'Made-up words.') ->> 'reason', 'recording_refused',
  'nor when that very content is stored for the call');

-- What is due ----------------------------------------------------------------------------------
select pg_temp.deliver('h', 8, 'Made-up words.');
select set_eq($$select kind, ref from public.due_work('pgtap-work')$$,
  $$values ('analyse', pg_temp.id(1)), ('analyse', pg_temp.id(2))$$, 'every waiting transcript of the line is due, and none of another line');
select is((select count(*)::int from public.due_work('pgtap-work', p_limit => 1)), 1, 'the limit holds');
select is(pg_temp.transcript_event_id(1), 'analyse:' || pg_temp.id(1) || ':0:0:0', 'the event id says which call, which request, which attempt and which quarter of an hour');
select is(pg_temp.transcript_event_id(1), pg_temp.transcript_event_id(1), 'asked twice, it is the same');
update public.call_transcript set waiting_since = now() - interval '16 minutes' where call_id = pg_temp.id(1);
select is(pg_temp.transcript_event_id(1), 'analyse:' || pg_temp.id(1) || ':0:0:1', 'after 15 minutes it is new');
select is((select ref from public.due_work('pgtap-work') limit 1), pg_temp.id(1), 'the oldest comes first');

select is((select count(*)::int from public.claim_transcripts(1, pg_temp.id(1), 600, 3)), 1, 'a transcript is claimed');
select is(pg_temp.transcript_event_id(1), null, 'a claimed transcript is not due');
select is(public.request_analysis(pg_temp.id(1)), false, 'and a person cannot ask for it again meanwhile');
select public.fail_analysis(pg_temp.id(1), 'made-up reason');
select is(pg_temp.transcript_event_id(1), 'analyse:' || pg_temp.id(1) || ':0:1:1', 'after a failed attempt it is due again, with a new event id');
select is(public.request_analysis(pg_temp.id(2)), false, 'a waiting transcript cannot be asked for again');

-- Out of attempts, and Retry ---------------------------------------------------------------------
update public.call_transcript set attempts = 3 where call_id = pg_temp.id(1);
select is(pg_temp.transcript_event_id(1), null, 'a transcript that failed three times is no longer due');
select is(public.background_work_age('pgtap-work') - 'oldest_seconds',
  '{"waiting": 1, "oldest_kind": "analyse", "set_aside": 1}'::jsonb, 'it is counted as set aside and not as waiting');
select is(public.request_analysis(pg_temp.id(1)), true, 'a person can ask for it again');
select is((select status || ' ' || attempts || ' ' || requests || ' ' || coalesce(status_reason, 'no reason') from public.call_transcript where call_id = pg_temp.id(1)),
  'received 0 1 no reason', 'it waits again, with all its attempts');
select is(pg_temp.transcript_event_id(1), 'analyse:' || pg_temp.id(1) || ':1:0:0', 'with a new event id');
select is(public.request_analysis(pg_temp.id(1)), false, 'asking twice changes nothing');

-- A run that died on its last attempt
update public.call_transcript set attempts = 3, claimed_until = now() + interval '1 minute' where call_id = pg_temp.id(1);
select is(public.set_aside_stopped_analyses('pgtap-work', 3), 0, 'a run that still holds its last claim is left alone');
update public.call_transcript set claimed_until = now() - interval '1 minute' where call_id = pg_temp.id(1);
select is(public.set_aside_stopped_analyses('pgtap-other', 3), 0, 'so is another line');
select is(public.set_aside_stopped_analyses('pgtap-work', 3), 1, 'a run that died on its last attempt is set aside');
select is((select status from public.call_transcript where call_id = pg_temp.id(1)), 'failed', 'as failed, so the page offers Retry');

-- A transcript without its text
select pg_temp.deliver('i', 5, 'Made-up words.');
update public.call_transcript set lines = null, text_deleted_at = now() where call_id = pg_temp.id(5);
select is(pg_temp.transcript_event_id(5), null, 'a transcript whose text is gone is not due');

-- The check for suggestions ------------------------------------------------------------------------
select is(pg_temp.analyse(2), true, 'an analysis is saved');
select is((select requests from public.suggestion_check where script_version = -9601), 1, 'and leaves one open check, also without doubts');
select is(pg_temp.analyse(2), false, 'saving it again is refused');
select is((select requests from public.suggestion_check where script_version = -9601), 1, 'and asks for nothing');
select is(public.request_analysis(pg_temp.id(2)), false, 'a finished analysis cannot be asked for again');
select is((select kind || ' ' || ref from public.due_work('any', pg_temp.id(2))), 'suggest ' || pg_temp.open_check(),
  'the call id of a finished analysis gives the check of its script version');
select is(pg_temp.check_event_id(), 'suggest:' || pg_temp.open_check() || ':0:0', 'a check has its event id too');

select is((select requests || ' ' || runs from public.claim_suggestion_check(pg_temp.open_check(), 600)), '1 1', 'a run claims the check');
select is((select count(*)::int from public.claim_suggestion_check(pg_temp.open_check(), 600)), 0, 'a second run gets nothing');
select is(pg_temp.check_event_id(), null, 'a claimed check is not due');
select is((public.background_work_age('pgtap-work') ->> 'waiting')::int, 1, 'but still counts as waiting');
select pg_temp.deliver('j', 6, 'Made-up words.');
select pg_temp.analyse(6);
select is((select count(*) || ' ' || max(requests) from public.suggestion_check where script_version = -9601), '1 2',
  'an analysis saved meanwhile adds a request and no row');
select is(public.finish_suggestion_check(pg_temp.open_check(), 1), false, 'the run saw one request, so the check stays open');
select is(pg_temp.check_event_id(), 'suggest:' || pg_temp.open_check() || ':1:0', 'and is due again, with a new event id');
select is(public.finish_suggestion_check(pg_temp.open_check(), 2), true, 'with the number it saw, a run closes the check');
select pg_temp.deliver('k', 7, 'Made-up words.');
select pg_temp.analyse(7);
select is((select count(*) || ' ' || count(done_at) from public.suggestion_check where script_version = -9601), '2 1', 'the next analysis opens a new one');

-- Who writes, and what goes with a version ---------------------------------------------------------
set local role service_role;
select throws_ok($$insert into public.suggestion_check (script_version) values (-9601)$$,
  '42501', 'permission denied for table suggestion_check', 'the app''s role cannot write a check directly');
reset role;
-- Only the reset may remove a version, and only one made from simulated calls: the reset, on a list of its own.
insert into public.list_rules_version (version, settings, change_summary, approved_by) values (-9601, '{}'::jsonb, 'pgtap', 'pgtap');
insert into public.firm_group (id, city_key, seq, rules_version, created_by) values (pg_temp.id(9), 'zzpgtap-work', 1, -9601, 'pgtap');
insert into public.group_member (group_id, firm_id, position, slot, reason)
values (pg_temp.id(9), '00000000-0000-0000-00a9-0000000000b2', 1, 'solo', 'pgtap');
insert into public.call_doubt (id, call_id, script_version, is_simulated, doubt_type, quote, line_index, answered)
values (pg_temp.id(1), pg_temp.id(2), -9601, true, 'cost', 'Made-up words.', 1, false);
insert into public.script_proposal (id, script_version, doubt_type, step_id, action, proposed_lines, wording_source, reason,
  calls_raised, calls_analysed, simulated_calls_raised, simulated_calls_analysed, threshold,
  status, decided_by, decided_at, final_lines, result_version)
values (pg_temp.id(1), -9601, 'cost', 'offer', 'add_line', '["made-up"]', 'model', 'pgtap', 3, 3, 3, 3, 3,
  'approved', 'pgtap', now(), '["made-up"]', -9600);
insert into public.script_proposal_call (proposal_id, doubt_id, call_id) values (pg_temp.id(1), pg_temp.id(1), pg_temp.id(2));
insert into public.script_version (version, line, content, base_version, proposal_id, based_on_simulated_calls, approved_by)
values (-9600, 'pgtap-work', '{"steps": []}'::jsonb, -9601, pg_temp.id(1), true, 'pgtap');
insert into public.suggestion_check (script_version) values (-9600);
select is(public.reset_simulation(pg_temp.id(9)) -> 'versions_removed', '[-9600]'::jsonb, 'the reset removes a version that has an open check');
select is((select count(*)::int from public.suggestion_check where script_version = -9600), 0, 'and the check goes with it');

select * from finish();
rollback;
