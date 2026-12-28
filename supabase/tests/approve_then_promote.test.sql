-- Approve, withdraw and promote: what the database itself refuses and keeps.
-- Fixture, all made-up and rolled back at the end: the script line 'pgtap-promote' (version -9500)
-- with four suggestions, ...f1 to ...f4; ...f3 has no wording, because only Capzy can answer it.
begin;
select plan(36);

insert into public.script_version (version, line, content, approved_by) values
  (-9500, 'pgtap-promote', '{"steps": [{"id": "trust"}, {"id": "offer"}]}'::jsonb, 'starting version');
insert into public.script_proposal (id, script_version, doubt_type, step_id, action, proposed_lines, wording_source, reason,
  calls_raised, calls_analysed, simulated_calls_raised, simulated_calls_analysed, threshold)
select ('00000000-0000-0000-00a8-0000000000f' || n)::uuid, -9500, d, 'offer', 'add_line', words::jsonb, source, 'reason ' || n, 3, 5, 3, 5, 3
  from (values (1, 'cost', '["made-up"]', 'model'), (2, 'earnings', '["made-up"]', 'model'),
               (3, 'fca', '[]', 'needs_capzy'), (4, 'percentage', '["made-up"]', 'model')) v (n, d, words, source);

create function pg_temp.id(n int) returns uuid language sql as $$ select ('00000000-0000-0000-00a8-0000000000f' || n)::uuid $$;
create function pg_temp.change(n int, line text) returns jsonb language sql as
  $$ select jsonb_build_object('proposal_id', pg_temp.id(n), 'added_lines', jsonb_build_array(line)) $$;
create function pg_temp.content(variadic doubts text[]) returns jsonb language sql as
  $$ select jsonb_build_object('steps', jsonb_build_array(jsonb_build_object('id', 'offer', 'answersDoubts', to_jsonb(doubts)))) $$;
-- Promotes as a sales lead and gives back "message hint" of the refusal: throws_ok cannot see a hint.
create function pg_temp.refusal(p_base int, p_content jsonb, p_changes jsonb) returns text language plpgsql as $$
declare
  v_message text;
  v_hint text;
begin
  perform public.promote_approved(p_base, 'pgtap ann', 'sales_lead', p_content, p_changes, 's');
  return 'not refused';
exception when others then
  get stacked diagnostics v_message = message_text, v_hint = pg_exception_hint;
  return btrim(v_message || ' ' || coalesce(v_hint, ''));
end $$;

-- Who may decide ------------------------------------------------------------------------------
select throws_ok($$select public.approve_suggestion(pg_temp.id(1), 'pgtap ann', 'salesperson', '["a"]', false)$$,
  'P0001', 'sales_lead_only', 'a salesperson cannot approve');
select throws_ok($$select public.withdraw_approval(pg_temp.id(1), 'pgtap ann', 'salesperson')$$,
  'P0001', 'sales_lead_only', 'nor withdraw an approval');
select throws_ok($$select public.promote_approved(-9500, 'pgtap ann', 'salesperson', '{}', '[{}]', 's')$$,
  'P0001', 'sales_lead_only', 'nor promote');
select throws_ok($$select public.reject_proposal(pg_temp.id(1), 'pgtap ann', null, 'no')$$,
  'P0001', 'sales_lead_only', 'nor reject');
select throws_ok($$select public.approve_suggestion(pg_temp.id(1), 'pgtap ann', 'sales_lead', '["  "]', false)$$,
  'P0001', 'text_required', 'an approval needs words');
select is(pg_temp.refusal(-9500, pg_temp.content('cost'), jsonb_build_array(pg_temp.change(1, 'one'))),
  'suggestions_undecided 4', 'nothing is promoted while nothing is decided, and the refusal says how many are left');

-- Approve and withdraw ------------------------------------------------------------------------
select is(public.approve_suggestion(pg_temp.id(1), 'pgtap ann', 'sales_lead', '["one"]', true) ->> 'approved', 'true', 'a sales lead approves');
select is(public.approve_suggestion(pg_temp.id(1), 'pgtap bob', 'sales_lead', '["other"]', true),
  '{"approved": false, "approved_by": "pgtap ann"}'::jsonb, 'a second approval changes nothing and names the first');
select is((select string_agg(status, ',' order by id) from public.script_proposal where script_version = -9500),
  'approved,open,open,open', 'the other suggestions stay open');
select is(public.latest_script_version('pgtap-promote'), -9500, 'and no version was made');
select is(public.withdraw_approval(pg_temp.id(1), 'pgtap bob', 'sales_lead') ->> 'withdrawn', 'true', 'an approval can be withdrawn');
select is((select status || coalesce(decided_by, '-') || coalesce(final_lines::text, '-') from public.script_proposal where id = pg_temp.id(1)),
  'open--', 'and the suggestion is open again, with no trace of the decision');
select lives_ok($$select public.approve_suggestion(pg_temp.id(1), 'pgtap ann', 'sales_lead', '["one"]', false),
                         public.approve_suggestion(pg_temp.id(2), 'pgtap bob', 'sales_lead', '["two"]', false)$$, 'two suggestions are approved');

-- Every suggestion must be decided ------------------------------------------------------------
create function pg_temp.both() returns jsonb language sql as
  $$ select jsonb_build_array(pg_temp.change(2, 'two'), pg_temp.change(1, 'one')) $$;
select is(pg_temp.refusal(-9500, pg_temp.content('cost', 'earnings'), pg_temp.both()),
  'suggestions_undecided 2', 'approved suggestions are not promoted while two others are open');
select throws_ok(
  $$select public.approve_proposal(pg_temp.id(3), 'pgtap ann', 'sales_lead', '{}', '["x"]', false, 's', '{}')$$,
  'P0001', 'script_changed', 'the old one-step approval cannot start a version past the waiting approvals');
select is(public.reject_proposal(pg_temp.id(4), 'pgtap ann', 'sales_lead', 'made-up reason') ->> 'rejected', 'true', 'one of them is rejected');
select is(pg_temp.refusal(-9500, pg_temp.content('cost', 'earnings'), pg_temp.both()),
  'suggestions_undecided 1', 'a suggestion without wording is undecided too');
select is((select status || ' ' || script_version || coalesce(raised_in_version::text, ' -') from public.script_proposal where id = pg_temp.id(3)),
  'open -9500 -', 'it has not moved');
select is(public.latest_script_version('pgtap-promote'), -9500, 'and there is no new version');
select is(public.reject_proposal(pg_temp.id(3), 'pgtap ann', 'sales_lead', 'made-up reason') ->> 'rejected', 'true', 'it is rejected');
select public.withdraw_approval(pg_temp.id(1), 'pgtap bob', 'sales_lead');
select is(pg_temp.refusal(-9500, pg_temp.content('earnings'), jsonb_build_array(pg_temp.change(2, 'two'))),
  'suggestions_undecided 1', 'a withdrawn approval is undecided again');
select public.approve_suggestion(pg_temp.id(1), 'pgtap ann', 'sales_lead', '["one"]', false);

-- Promote -------------------------------------------------------------------------------------
select throws_ok(
  $$select public.promote_approved(-9500, 'pgtap ann', 'sales_lead', pg_temp.content('cost'), jsonb_build_array(pg_temp.change(1, 'one')), 's')$$,
  'P0001', 'approvals_changed', 'a list that misses an approval is refused');
select throws_ok(
  $$select public.promote_approved(-9500, 'pgtap ann', 'sales_lead', pg_temp.content('cost', 'earnings'),
      jsonb_build_array(pg_temp.change(1, 'one'), pg_temp.change(2, 'old wording')), 's')$$,
  'P0001', 'approvals_changed', 'and so is a wording that is not the approved one');
select throws_ok(
  $$select public.promote_approved(-9500, 'pgtap ann', 'sales_lead', pg_temp.content('cost'),
      jsonb_build_array(pg_temp.change(1, 'one'), pg_temp.change(2, 'two')), 's')$$,
  'P0001', 'content_incomplete', 'and a script text that leaves an approved answer out');
select is(
  public.promote_approved(-9500, 'pgtap ann', 'sales_lead', pg_temp.content('cost', 'earnings'),
    pg_temp.both(), 's'),
  '{"version": -9499, "created": true, "promoted_by": "pgtap ann"}'::jsonb, 'all approved suggestions make one version');
select is(
  public.promote_approved(-9500, 'pgtap bob', 'sales_lead', pg_temp.content('cost', 'earnings'),
    pg_temp.both(), 's'),
  '{"version": -9499, "created": false, "promoted_by": "pgtap ann"}'::jsonb, 'the second press gets the same version back');
select is((select change_reason || '|' || base_version || '|' || jsonb_array_length(change -> 'changes') from public.script_version where version = -9499),
  E'reason 2\nreason 1|-9500|2', 'the version keeps its base, its changes and their reasons, in the order given');
select is((select string_agg(status || result_version, ',') from public.script_proposal where id in (pg_temp.id(1), pg_temp.id(2))),
  'approved-9499,approved-9499', 'both suggestions name the version they went into');
select is((select string_agg(status || ' ' || script_version, ',') from public.script_proposal where id in (pg_temp.id(3), pg_temp.id(4))),
  'rejected -9500,rejected -9500', 'the rejected suggestions stay where they were decided');
select is(pg_temp.refusal(-9499, pg_temp.content('cost'), jsonb_build_array(pg_temp.change(1, 'one'))),
  'nothing_approved', 'on the new version nothing is open and nothing is approved, so there is nothing to promote');

-- Permanent afterwards ------------------------------------------------------------------------
select throws_ok($$select public.withdraw_approval(pg_temp.id(1), 'pgtap ann', 'sales_lead')$$,
  'P0001', 'already_promoted', 'a promoted approval cannot be withdrawn');
select throws_like($$update public.script_proposal set final_lines = '["changed"]' where id = pg_temp.id(1)$$,
  '%it is permanent%', 'nor changed, also not by the owner');

-- A version that comes from the code ----------------------------------------------------------
insert into public.script_proposal (id, script_version, doubt_type, step_id, action, proposed_lines, wording_source, reason,
  calls_raised, calls_analysed, simulated_calls_raised, simulated_calls_analysed, threshold)
values (pg_temp.id(5), -9499, 'fca', 'offer', 'add_line', '["made-up"]', 'model', 'reason 5', 3, 5, 3, 5, 3);
select public.approve_suggestion(pg_temp.id(5), 'pgtap ann', 'sales_lead', '["five"]', false);
insert into public.script_version (version, line, content, base_version, approved_by)
values (-9498, 'pgtap-promote', '{"steps": []}'::jsonb, -9499, 'code change');
select is((select status || ' ' || script_version || ' ' || raised_in_version || ' ' || final_lines from public.script_proposal where id = pg_temp.id(5)),
  'approved -9498 -9499 ["five"]', 'a waiting approval is not lost when the script changes in the code: it waits on the new version');

-- What the app's role may write directly -------------------------------------------------------
set local role service_role;
select throws_ok($$update public.script_proposal set status = 'approved' where script_version = -9498$$,
  '42501', null, 'the app''s role cannot write a decision');
select throws_ok(
  $$insert into public.script_proposal (script_version, doubt_type, status, step_id, action, proposed_lines, wording_source, reason,
      calls_raised, calls_analysed, simulated_calls_raised, simulated_calls_analysed, threshold)
    values (-9498, 'cost', 'approved', 'offer', 'add_line', '["x"]', 'model', 'r', 3, 3, 3, 3, 3)$$,
  '42501', null, 'nor a suggestion that is born approved');
select lives_ok($$update public.script_proposal set calls_raised = 4, updated_at = now() where script_version = -9498$$,
  'it can still bring the counts up to date');
reset role;

select * from finish();
rollback;
