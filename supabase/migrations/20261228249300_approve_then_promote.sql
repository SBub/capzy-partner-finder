-- Approve and promote are two steps.
--
-- Before: approving one suggestion started the next script version at once and closed every other
-- open suggestion, so a sales lead could never accept more than one.
--
-- Now:
--   * approve_suggestion    a decision on ONE suggestion. The script in use does not change.
--   * withdraw_approval     takes an approval back, until it is promoted.
--   * promote_approved      takes every approved suggestion that waits and makes ONE new version.
--
-- How a row reads: status 'approved' without result_version is waiting to be promoted; 'approved'
-- with result_version is part of that version. Every row approved before this migration has its
-- result_version already, so no saved row is changed here.
--
-- What must never go wrong, and where it is enforced:
--   * two leads promoting at once make one version       promote_approved (lock, then compare the base version)
--   * the lead promotes exactly what was on the screen   promote_approved compares ids and final wording
--   * no approval is lost or applied twice               every waiting row must be in the call; result_version is set once
--   * a promoted suggestion never changes                script_proposal_promoted_is_permanent
--   * a decision is made through a function only         the app's role may write the counts, nothing else
-- Additive: one column, five functions, one trigger; new bodies for three functions (same names,
-- arguments and answers), and reject_proposal now runs as the record writer.

-- The version whose calls raised the suggestion, when it was carried to a newer one. Null: its own
-- script_version. The counts of a carried suggestion belong to that version and stay as they were.
alter table script_proposal add column raised_in_version int references script_version (version);

-- Does this script text answer the doubt? The changed step names the doubts it answers.
create function script_answers_doubt(p_content jsonb, p_doubt text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select exists (
    select 1 from jsonb_path_query(p_content, 'lax $.steps[*].answersDoubts[*]') a where a = to_jsonb(p_doubt)
  );
$$;

-- Approve one suggestion, with its final wording. Two leads at once: one decision stands, the
-- second gets approved = false and the name of the first.
-- Errors: sales_lead_only, actor_required, proposal_not_found, proposal_closed, text_required.
create function approve_suggestion(p_id uuid, p_actor text, p_role text, p_final_lines jsonb, p_edited boolean)
returns jsonb language plpgsql as $$
declare v_p script_proposal%rowtype;
begin
  if p_role is distinct from 'sales_lead' then raise exception 'sales_lead_only'; end if;
  if coalesce(btrim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  -- The lock of every function that starts a version: an approval is before a promotion or after it.
  perform pg_advisory_xact_lock(hashtext('script_version'));
  select * into v_p from script_proposal where id = p_id for update;
  if not found then raise exception 'proposal_not_found'; end if;
  if v_p.status = 'approved' then
    return jsonb_build_object('approved', false, 'approved_by', v_p.decided_by);
  end if;
  if v_p.status <> 'open' then raise exception 'proposal_closed' using hint = v_p.status; end if;
  if p_final_lines is null or jsonb_typeof(p_final_lines) <> 'array' or jsonb_array_length(p_final_lines) = 0
     or jsonb_path_exists(p_final_lines, 'strict $[*] ? (@.type() != "string" || @ like_regex "^\\s*$")') then
    raise exception 'text_required';
  end if;
  update script_proposal
     set status = 'approved', decided_by = p_actor, decided_at = now(), final_lines = p_final_lines,
         edited = coalesce(p_edited, false), updated_at = now()
   where id = p_id;
  return jsonb_build_object('approved', true, 'approved_by', p_actor);
end $$;

-- Take an approval back: the suggestion is open again, with the wording first proposed.
-- Errors: sales_lead_only, actor_required, proposal_not_found, already_promoted, proposal_closed.
create function withdraw_approval(p_id uuid, p_actor text, p_role text) returns jsonb language plpgsql as $$
declare v_p script_proposal%rowtype;
begin
  if p_role is distinct from 'sales_lead' then raise exception 'sales_lead_only'; end if;
  if coalesce(btrim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  perform pg_advisory_xact_lock(hashtext('script_version'));
  select * into v_p from script_proposal where id = p_id for update;
  if not found then raise exception 'proposal_not_found'; end if;
  if v_p.status = 'open' then return jsonb_build_object('withdrawn', false); end if;
  if v_p.result_version is not null then raise exception 'already_promoted' using hint = v_p.result_version::text; end if;
  if v_p.status <> 'approved' then raise exception 'proposal_closed' using hint = v_p.status; end if;
  update script_proposal
     set status = 'open', decided_by = null, decided_at = null, final_lines = null, edited = null, updated_at = now()
   where id = p_id;
  return jsonb_build_object('withdrawn', true);
end $$;

-- Promote: one new version with every approved suggestion that waits on p_base.
--   p_content   the whole script text with all the changes applied (worked out by the app)
--   p_changes   one entry per suggestion, in script order:
--               { proposal_id, doubt_type, action, step_id, added_lines, step_before, step_after }
-- Pressing twice, or two leads at once: the second gets the same version back with created = false.
-- Errors: sales_lead_only, actor_required, content_required, nothing_approved, version_not_found,
--         script_changed (another version came first), approvals_changed (an approval was added,
--         withdrawn or reworded since the list was read), content_incomplete.
create function promote_approved(p_base int, p_actor text, p_role text, p_content jsonb, p_changes jsonb, p_summary text)
returns jsonb language plpgsql as $$
declare
  v_ids uuid[];
  v_line text;
  v_latest int;
  v_new int;
  v_done int;
  v_waiting int;
  v_same int;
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

  -- What was not decided is not lost. A doubt the new version already answers is closed with that
  -- reason; everything else moves on to the new version and stays open.
  update script_proposal
     set status = 'superseded', decided_at = now(), updated_at = now(),
         decision_reason = format('Version %s already answers this doubt. It is suggested again if it keeps coming up.', v_new)
   where script_version = p_base and status = 'open' and script_answers_doubt(p_content, doubt_type);
  update script_proposal
     set script_version = v_new, raised_in_version = coalesce(raised_in_version, script_version), updated_at = now()
   where script_version = p_base and status = 'open';
  return jsonb_build_object('version', v_new, 'created', true, 'promoted_by', p_actor);
end $$;

-- A suggestion that went into a version is part of a permanent record.
create function script_proposal_promoted_is_permanent() returns trigger language plpgsql as $$
begin
  raise exception 'UPDATE on script_proposal is not allowed: this suggestion is part of version %, it is permanent', old.result_version;
end $$;
create trigger script_proposal_promoted_is_permanent before update on script_proposal
  for each row when (old.result_version is not null) execute function script_proposal_promoted_is_permanent();

-- A version that did not come from a suggestion (the script text changed in the code) closes the open
-- suggestions, as before. An approval that waits is a decision a lead made: it moves on to the new
-- version and still waits, so it is neither lost nor applied without a promotion.
create or replace function script_version_closes_open_suggestions() returns trigger language plpgsql as $$
begin
  if new.proposal_id is not null then return new; end if;
  update script_proposal p
     set status = 'superseded', decided_at = now(), updated_at = now(),
         decision_reason = format('Version %s replaced the script this suggestion was made for. The doubt is counted afresh under the new version and is suggested again if it keeps coming up.', new.version)
   where p.status = 'open'
     and p.script_version in (select v.version from script_version v where v.line = new.line and v.version < new.version);
  update script_proposal p
     set script_version = new.version, raised_in_version = coalesce(p.raised_in_version, p.script_version), updated_at = now()
   where p.status = 'approved' and p.result_version is null
     and p.script_version in (select v.version from script_version v where v.line = new.line and v.version < new.version);
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Functions that already belong to the no-login roles. The right to act for their owners is taken for
-- these statements and given back at the end of the file.
-- ---------------------------------------------------------------------------
do $$
begin
  execute format('grant capzy_records, capzy_simulation_reset to %I with set true, inherit true', current_user);
  grant create on schema public to capzy_records;
end $$;

-- The one-step approval of the code before this change. It stays while that code may still run (a
-- release migrates first). One addition: it refuses while approvals wait, because it would start a
-- version without them. Remove it in a later migration, once no running code calls it.
create or replace function approve_proposal(
  p_id uuid, p_actor text, p_role text, p_content jsonb, p_final_lines jsonb, p_edited boolean, p_summary text, p_change jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_p script_proposal%rowtype;
  v_line text;
  v_latest int;
  v_new int;
begin
  if p_role is distinct from 'sales_lead' then raise exception 'sales_lead_only'; end if;
  if coalesce(trim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  perform pg_advisory_xact_lock(hashtext('script_version'));
  select * into v_p from script_proposal where id = p_id for update;
  if not found then raise exception 'proposal_not_found'; end if;
  if v_p.status = 'approved' and v_p.result_version is not null then
    return jsonb_build_object('version', v_p.result_version, 'created', false, 'approved_by', v_p.decided_by);
  end if;
  if v_p.status <> 'open' then raise exception 'proposal_closed' using hint = v_p.status; end if;
  select line into v_line from script_version where version = v_p.script_version;
  v_latest := latest_script_version(v_line);
  if v_latest <> v_p.script_version then raise exception 'script_changed' using hint = v_latest::text; end if;
  if exists (select 1 from script_proposal w where w.script_version = v_latest and w.status = 'approved' and w.result_version is null) then
    raise exception 'script_changed' using hint = 'approved suggestions wait to be promoted';
  end if;
  if p_final_lines is null or jsonb_typeof(p_final_lines) <> 'array' or jsonb_array_length(p_final_lines) = 0 then
    raise exception 'text_required';
  end if;

  v_new := v_latest + 1;
  insert into script_version (version, line, content, change_summary, change_reason, base_version, approved_by, proposal_id, change, based_on_simulated_calls)
  values (v_new, v_line, p_content, p_summary, v_p.reason, v_latest, p_actor, p_id, p_change, v_p.simulated_calls_raised > 0);
  update script_proposal
     set status = 'approved', decided_by = p_actor, decided_at = now(), final_lines = p_final_lines,
         edited = coalesce(p_edited, false), result_version = v_new, updated_at = now()
   where id = p_id;
  update script_proposal
     set status = 'superseded', decided_at = now(), updated_at = now(),
         decision_reason = format('Version %s was approved first. One change per version; this doubt is suggested again if it keeps coming up.', v_new)
   where script_version = v_p.script_version and status = 'open';
  return jsonb_build_object('version', v_new, 'created', true, 'approved_by', p_actor);
end $$;

-- The simulation reset. Only the part about script versions differs from 20261228230000: a version can
-- now hold several suggestions, so it goes only when EVERY one of them goes, and otherwise it stays
-- with all of them.
create or replace function capzy_private.reset_simulation(p_group_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_calls uuid[];
  v_firms uuid[];
  v_restore uuid[];
  v_dead uuid[];
  v_kept int[] := '{}';
  v_deleted_versions int[] := '{}';
  v_version int;
  v_proposals int;
  v_before int;
  v_snapshots int;
begin
  if not exists (select 1 from firm_group where id = p_group_id) then raise exception 'group_not_found'; end if;
  perform pg_advisory_xact_lock(hashtext('script_version'));

  select coalesce(array_agg(c.id), '{}'), coalesce(array_agg(distinct c.firm_id), '{}')
    into v_calls, v_firms
    from sales_call c join group_member m on m.firm_id = c.firm_id
   where m.group_id = p_group_id and c.is_simulated;

  -- Only firms whose present status came from one of these simulated calls are put back.
  select coalesce(array_agg(f), '{}') into v_restore
    from unnest(v_firms) f
   where (select sc.call_id from status_change sc where sc.firm_id = f order by sc.at desc, sc.id desc limit 1) = any (v_calls);

  select coalesce(array_agg(distinct pc.proposal_id), '{}') into v_dead
    from script_proposal_call pc where pc.call_id = any (v_calls);

  delete from status_change where call_id = any (v_calls);
  delete from sales_call where id = any (v_calls) and is_simulated;     -- transcripts and doubts go with them
  delete from transcript_event where call_id = any (v_calls);

  -- A suggestion that still has supporting calls (another list, real calls) stays.
  select coalesce(array_agg(p.id), '{}') into v_dead
    from script_proposal p
   where p.id = any (v_dead) and not exists (select 1 from script_proposal_call pc where pc.proposal_id = p.id);

  select count(*) into v_before from script_proposal;
  for v_version in
    select distinct p.result_version from script_proposal p
     where p.id = any (v_dead) and p.result_version is not null order by 1 desc
  loop
    if exists (select 1 from sales_call c where c.script_version = v_version)
       or exists (select 1 from script_version c where c.base_version = v_version)
       or exists (select 1 from script_proposal p
                   where (p.script_version = v_version or p.result_version = v_version) and p.id <> all (v_dead)) then
      v_kept := v_kept || v_version;
      select coalesce(array_agg(p.id), '{}') into v_dead
        from script_proposal p where p.id = any (v_dead) and p.result_version is distinct from v_version;
    else
      delete from script_proposal where script_version = v_version and id = any (v_dead);
      delete from script_version where version = v_version;
      v_deleted_versions := v_deleted_versions || v_version;
    end if;
  end loop;
  delete from script_proposal where id = any (v_dead);
  select v_before - count(*) into v_proposals from script_proposal;

  -- A firm whose "do not contact" is real is refused by the guard here, and the whole reset fails
  -- with nothing changed. It cannot be in v_restore in the first place: its last status change
  -- would belong to a real call.
  update firm_status s
     set status = coalesce((select sc.to_status from status_change sc
                             where sc.firm_id = s.firm_id and sc.event = 'result_saved'
                             order by sc.at desc limit 1), 'new'),
         status_is_simulated = false,
         reserved_by = null, reserved_until = null, callback_at = null, callback_owner = null, notes_missing = false
   where s.firm_id = any (v_restore) and s.status_is_simulated;

  -- The profile "at first contact" was taken by a simulated call: the first real call takes it again.
  delete from firm_profile_snapshot p
   where p.firm_id = any (v_firms) and not exists (select 1 from sales_call c where c.firm_id = p.firm_id);
  get diagnostics v_snapshots = row_count;

  return jsonb_build_object(
    'calls_removed', coalesce(array_length(v_calls, 1), 0),
    'firms_restored', coalesce(array_length(v_restore, 1), 0),
    'proposals_removed', v_proposals,
    'versions_removed', to_jsonb(v_deleted_versions),
    'kept_versions', to_jsonb(v_kept),
    'profiles_removed', v_snapshots);
end $$;

-- ---------------------------------------------------------------------------
-- WHO MAY WRITE
-- ---------------------------------------------------------------------------
-- A decision is now worth something before a version exists, so the app's role must not be able to
-- write one. It keeps what the code writes directly: a new open suggestion, and the counts.
revoke insert, update on script_proposal from service_role;
grant insert (script_version, doubt_type, step_id, action, proposed_lines, wording_source, wording_note, reason,
              calls_raised, calls_analysed, simulated_calls_raised, simulated_calls_analysed, threshold)
  on script_proposal to service_role;
grant update (calls_raised, calls_analysed, simulated_calls_raised, simulated_calls_analysed, updated_at)
  on script_proposal to service_role;

do $$
declare
  v_fn regprocedure;
  v_name text;
begin
  foreach v_name in array array[
    'public.approve_suggestion(uuid, text, text, jsonb, boolean)',
    'public.withdraw_approval(uuid, text, text)',
    'public.promote_approved(integer, text, text, jsonb, jsonb, text)',
    'public.reject_proposal(uuid, text, text, text)'
  ] loop
    v_fn := v_name::regprocedure;
    execute format('alter function %s security definer set search_path = public, pg_temp', v_fn);
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role, %I', v_fn, current_user);
    execute format('alter function %s owner to capzy_records', v_fn);
  end loop;
  revoke all on function script_answers_doubt(jsonb, text), script_proposal_promoted_is_permanent() from public, anon, authenticated;
  grant execute on function script_answers_doubt(jsonb, text) to service_role, capzy_records;
  revoke create on schema public from capzy_records;
  execute format('revoke capzy_records, capzy_simulation_reset from %I granted by %I', current_user, current_user);
end $$;
