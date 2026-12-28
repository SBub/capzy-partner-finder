-- "Reset the simulation" no longer opens the permanent records with a session setting.
--
-- What was wrong: the guards on status_change and firm_profile_snapshot let a DELETE through when
-- the setting capzy.simulation_reset was 'on'. Any session can switch a setting on by hand, so
-- anyone with SQL access could erase the history of every simulated call.
--
-- What decides now: WHO runs the statement, which a session cannot forge.
--   * capzy_simulation_reset   a role nobody can log in as and nobody is a member of.
--   * capzy_private.reset_simulation(group)   the reset, owned by that role and run with its
--     rights (security definer). It lives outside the schema the API serves; the public function
--     reset_simulation(group) only passes the call on, so the app calls it as before.
--   * the guards allow the exception only when current_user is that role AND the row itself
--     belongs to a simulated call. The only way to be that role is to call the reset function,
--     and the reset function only does the reset.
-- Additive: one role, one schema, one new function, new bodies for two guards and for the
-- public reset function (same name, same arguments, same answer).

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'capzy_simulation_reset') then
    -- bypassrls: every table has row-level security with no policy, so without it this role
    -- would see nothing. It gets only the table rights listed below.
    create role capzy_simulation_reset nologin noinherit bypassrls;
  end if;
end $$;

create schema if not exists capzy_private;
revoke all on schema capzy_private from public;
grant usage on schema capzy_private to service_role, capzy_simulation_reset;

grant usage on schema public to capzy_simulation_reset;
grant select on firm, firm_group, group_member, sales_call, status_change, firm_status, firm_profile_snapshot,
  do_not_contact, script_version, script_proposal, script_proposal_call, transcript_event
  to capzy_simulation_reset;
grant delete on status_change, sales_call, transcript_event, script_proposal, script_version, firm_profile_snapshot
  to capzy_simulation_reset;
grant update on firm_status to capzy_simulation_reset;
-- The guard on firm_status asks this while the reset puts a status back.
grant execute on function is_do_not_contact(text, text, text) to capzy_simulation_reset;

-- The same steps as reset_simulation in 20261228221000, without the session setting.
create function capzy_private.reset_simulation(p_group_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_calls uuid[];
  v_firms uuid[];
  v_restore uuid[];
  v_dead uuid[];
  v_kept int[] := '{}';
  v_deleted_versions int[] := '{}';
  v_row record;
  v_proposals int;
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

  for v_row in
    select sv.version, sv.proposal_id from script_version sv where sv.proposal_id = any (v_dead) order by sv.version desc
  loop
    if exists (select 1 from sales_call c where c.script_version = v_row.version)
       or exists (select 1 from script_version c where c.base_version = v_row.version)
       or exists (select 1 from script_proposal p where p.script_version = v_row.version and p.id <> all (v_dead)) then
      v_kept := v_kept || v_row.version;
      v_dead := array_remove(v_dead, v_row.proposal_id);
    else
      delete from script_proposal where script_version = v_row.version and id = any (v_dead);
      delete from script_version where version = v_row.version;
      v_deleted_versions := v_deleted_versions || v_row.version;
    end if;
  end loop;
  delete from script_proposal where id = any (v_dead);
  get diagnostics v_proposals = row_count;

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

-- Who may call it is settled BEFORE the function changes owner: afterwards only its owner could.
revoke all on function capzy_private.reset_simulation(uuid) from public;
grant execute on function capzy_private.reset_simulation(uuid) to service_role;

-- Hand the function to the role. Changing an owner needs, for this one statement, the right to
-- act as the new owner and the new owner's right to create in the schema; both are taken back.
-- (The role that runs the migration is named in full: this server stops on "grant ... to current_user".)
do $$
begin
  execute format('grant capzy_simulation_reset to %I with set true, inherit false', current_user);
  grant create on schema capzy_private to capzy_simulation_reset;
  alter function capzy_private.reset_simulation(uuid) owner to capzy_simulation_reset;
  revoke create on schema capzy_private from capzy_simulation_reset;
  execute format('revoke capzy_simulation_reset from %I granted by %I', current_user, current_user);
end $$;

-- The function the app calls: unchanged name, arguments and answer.
create or replace function reset_simulation(p_group_id uuid) returns jsonb language sql as $$
  select capzy_private.reset_simulation(p_group_id);
$$;

-- The two guards: the door opens for the reset role only, and only for rows of simulated calls.
create or replace function status_change_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_user = 'capzy_simulation_reset'
     and old.call_id is not null
     and exists (select 1 from sales_call c where c.id = old.call_id and c.is_simulated is true) then
    return old;
  end if;
  raise exception '% on % is not allowed: this record is permanent', tg_op, tg_table_name;
end $$;

create or replace function firm_profile_snapshot_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_user = 'capzy_simulation_reset'
     and not exists (select 1 from sales_call c where c.firm_id = old.firm_id and c.is_simulated is not true) then
    return old;
  end if;
  raise exception '% on % is not allowed: this record is permanent', tg_op, tg_table_name;
end $$;

revoke execute on all functions in schema public from anon, authenticated, public;
grant execute on all functions in schema public to service_role;
