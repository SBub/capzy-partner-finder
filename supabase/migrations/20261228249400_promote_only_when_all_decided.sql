-- Promote only when every suggestion is decided.
--
-- Before: promote_approved took the approved suggestions and carried the undecided ones to the new
-- version, so a version could start half decided.
--
-- Now, and where it is enforced:
--   * nothing is promoted while a suggestion is open     promote_approved counts them under the lock
--   * a new suggestion cannot slip in between            script_proposal_for_latest_version takes the same lock
--   * every decision is before a promotion or after it   approve_suggestion, withdraw_approval and, from
--                                                        here on, reject_proposal take the same lock
-- Additive: new bodies for two functions (same names, arguments, answers, owner and grants) and one
-- comment. No saved row is changed.

-- Both functions belong to the no-login role capzy_records. The right to act for it is taken for these
-- statements and given back at the end of the file.
do $$
begin
  execute format('grant capzy_records to %I with set true, inherit true', current_user);
  grant create on schema public to capzy_records;
end $$;

-- Promote: one new version with every approved suggestion that waits on p_base.
--   p_content   the whole script text with all the changes applied (worked out by the app)
--   p_changes   one entry per suggestion, in script order:
--               { proposal_id, doubt_type, action, step_id, added_lines, step_before, step_after }
-- Pressing twice, or two leads at once: the second gets the same version back with created = false.
-- That answer comes before the check for undecided suggestions, because the new version may have some.
-- Errors: sales_lead_only, actor_required, content_required, nothing_approved, version_not_found,
--         script_changed (another version came first), suggestions_undecided (the hint says how many),
--         approvals_changed (an approval was added, withdrawn or reworded since the list was read),
--         content_incomplete.
create or replace function promote_approved(p_base int, p_actor text, p_role text, p_content jsonb, p_changes jsonb, p_summary text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_ids uuid[];
  v_line text;
  v_latest int;
  v_new int;
  v_done int;
  v_waiting int;
  v_same int;
  v_open int;
begin
  if p_role is distinct from 'sales_lead' then raise exception 'sales_lead_only'; end if;
  if coalesce(btrim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  if p_content is null or jsonb_typeof(p_content) <> 'object' then raise exception 'content_required'; end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'array' or jsonb_array_length(p_changes) = 0 then
    raise exception 'nothing_approved';
  end if;
  select array_agg((c.value ->> 'proposal_id')::uuid order by c.ordinality) into v_ids
    from jsonb_array_elements(p_changes) with ordinality c;

  perform pg_advisory_xact_lock(hashtext('script_version'));
  select line into v_line from script_version where version = p_base;
  if not found then raise exception 'version_not_found'; end if;
  v_latest := latest_script_version(v_line);
  if v_latest <> p_base then
    -- Someone was faster. When these very suggestions went into one version, that version is the answer.
    select min(result_version) into v_done from script_proposal where id = any (v_ids)
    having count(result_version) = cardinality(v_ids) and min(result_version) = max(result_version);
    if v_done is not null then
      return jsonb_build_object('version', v_done, 'created', false,
        'promoted_by', (select approved_by from script_version where version = v_done));
    end if;
    raise exception 'script_changed' using hint = v_latest::text;
  end if;

  perform 1 from script_proposal where script_version = p_base and status in ('open', 'approved') order by id for update;
  -- Counted under the lock: a suggestion saved, or an approval withdrawn, a moment earlier is seen here.
  select count(*) into v_open from script_proposal where script_version = p_base and status = 'open';
  if v_open > 0 then raise exception 'suggestions_undecided' using hint = v_open::text; end if;
  select count(*) into v_waiting from script_proposal
   where script_version = p_base and status = 'approved' and result_version is null;
  if v_waiting = 0 then raise exception 'nothing_approved'; end if;
  select count(distinct p.id) into v_same
    from jsonb_array_elements(p_changes) c join script_proposal p on p.id = (c ->> 'proposal_id')::uuid
   where p.script_version = p_base and p.status = 'approved' and p.result_version is null
     and p.final_lines = c -> 'added_lines';
  if v_same <> v_waiting or jsonb_array_length(p_changes) <> v_waiting then raise exception 'approvals_changed'; end if;
  if exists (select 1 from script_proposal p where p.id = any (v_ids) and not script_answers_doubt(p_content, p.doubt_type)) then
    raise exception 'content_incomplete';
  end if;

  v_new := v_latest + 1;
  -- proposal_id keeps pointing at one suggestion (the first): the guards read it as "came from a
  -- suggestion". The full set is script_proposal.result_version.
  insert into script_version (version, line, content, change_summary, change_reason, base_version, approved_by, proposal_id, change, based_on_simulated_calls)
  select v_new, v_line, p_content, p_summary, string_agg(p.reason, E'\n' order by array_position(v_ids, p.id)), p_base, p_actor,
         v_ids[1], jsonb_build_object('changes', p_changes), bool_or(p.simulated_calls_raised > 0)
    from script_proposal p where p.id = any (v_ids);
  update script_proposal set result_version = v_new, updated_at = now() where id = any (v_ids);
  return jsonb_build_object('version', v_new, 'created', true, 'promoted_by', p_actor);
end $$;

-- Reject one suggestion, with a reason. The lock first, then the row, as in approve and withdraw.
-- Errors: sales_lead_only, actor_required, reason_required, proposal_not_found, proposal_closed.
create or replace function reject_proposal(p_id uuid, p_actor text, p_role text, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_p script_proposal%rowtype;
begin
  if p_role is distinct from 'sales_lead' then raise exception 'sales_lead_only'; end if;
  if coalesce(trim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'reason_required'; end if;
  perform pg_advisory_xact_lock(hashtext('script_version'));
  select * into v_p from script_proposal where id = p_id for update;
  if not found then raise exception 'proposal_not_found'; end if;
  if v_p.status = 'rejected' then return jsonb_build_object('rejected', false, 'rejected_by', v_p.decided_by); end if;
  if v_p.status <> 'open' then raise exception 'proposal_closed' using hint = v_p.status; end if;
  update script_proposal
     set status = 'rejected', decided_by = p_actor, decided_at = now(), decision_reason = p_reason, updated_at = now()
   where id = p_id;
  return jsonb_build_object('rejected', true, 'rejected_by', p_actor);
end $$;

comment on function script_version_closes_open_suggestions() is
  'Runs when a version starts from a script change in the code, the only place where a suggestion is carried to a newer version: a waiting approval moves on, open suggestions are closed. promote_approved never carries one, because it is refused while anything is undecided.';

do $$
begin
  revoke create on schema public from capzy_records;
  execute format('revoke capzy_records from %I granted by %I', current_user, current_user);
end $$;
