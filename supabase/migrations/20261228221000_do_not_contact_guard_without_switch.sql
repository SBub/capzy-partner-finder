-- Correction to 20261228220000_learning_from_calls.sql.
--
-- What was wrong: that migration rewrote firm_status_guard with an exception for reset_simulation,
-- written as  not (current_setting('capzy.simulation_reset', true) = 'on' and ...).
-- When the setting does not exist, current_setting gives NULL, the whole condition is NULL, and
-- "if NULL then raise" does not raise. So for a firm without a tombstone the guard let
-- "do not contact" be changed by anyone. A firm with a tombstone was still refused.
--
-- The fix removes the switch from this guard altogether. Whether a "do not contact" status may ever
-- change is now read from the row itself:
--   firm_status.status_is_simulated  true only when the status was written by the result of a
--                                    SIMULATED call. Written by record_result, nowhere else.
-- Rules of the guard, with no setting that could open them:
--   * a "do not contact" status that is not simulated can never change, and can never be relabelled
--     as simulated;
--   * whatever the label says, a firm that has a row in do_not_contact can never leave the status.
-- The tombstone table and its trigger are not touched.

alter table firm_status add column status_is_simulated boolean not null default false;

create or replace function firm_status_guard() returns trigger language plpgsql as $$
begin
  if old.status = 'do_not_contact' then
    if not coalesce(old.status_is_simulated, false)
       and (new.status is distinct from 'do_not_contact' or coalesce(new.status_is_simulated, false)) then
      raise exception 'do_not_contact is permanent';
    end if;
    if new.status is distinct from 'do_not_contact'
       and exists (select 1 from firm f where f.id = old.firm_id
                    and is_do_not_contact(f.company_number, f.google_place_id, f.website_domain)) then
      raise exception 'do_not_contact is permanent';
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

-- record_result: as in 20261228220000, plus the label on the status it writes.
create or replace function record_result(
  p_call_id uuid, p_actor text, p_result text,
  p_callback_at timestamptz default null, p_main_doubt text default null,
  p_not_interested_reason text default null, p_notes jsonb default null
) returns void language plpgsql as $$
declare
  v_call sales_call%rowtype;
  v_firm firm%rowtype;
  v_from text;
  v_firm_id uuid;
begin
  -- Lock order is always practice first, then rows: the same order as start_call.
  select firm_id into v_firm_id from sales_call where id = p_call_id;
  if not found then raise exception 'call_not_found'; end if;
  perform pg_advisory_xact_lock(hashtext('practice:' || practice_key_of(v_firm_id)));

  select * into v_call from sales_call where id = p_call_id for update;
  if not found then raise exception 'call_not_found'; end if;
  if v_call.ended_at is not null then raise exception 'result_already_saved'; end if;
  if v_call.actor <> p_actor then raise exception 'not_your_call'; end if;
  if p_result = 'call_back' and p_callback_at is null then raise exception 'callback_date_required'; end if;

  update sales_call
     set ended_at = now(), result = p_result, main_doubt = p_main_doubt,
         not_interested_reason = p_not_interested_reason, notes = p_notes
   where id = p_call_id;

  select status into v_from from firm_status where firm_id = v_call.firm_id for update;
  update firm_status
     set status = p_result,
         status_is_simulated = v_call.is_simulated,
         reserved_by = null, reserved_until = null,
         callback_at = case when p_result = 'call_back' then p_callback_at end,
         callback_owner = case when p_result = 'call_back' then p_actor end,
         notes_missing = (v_call.recording = 'refused' and p_notes is null and p_main_doubt is null
                          and p_result not in ('no_answer'))
   where firm_id = v_call.firm_id;

  insert into status_change (firm_id, from_status, to_status, event, actor, call_id)
  values (v_call.firm_id, v_from, p_result, 'result_saved', p_actor, p_call_id);

  -- A real call writes the permanent record. A simulated call does not: nobody asked us to stop.
  if p_result = 'do_not_contact' and not v_call.is_simulated then
    select * into v_firm from firm where id = v_call.firm_id;
    insert into do_not_contact (company_number, google_place_id, website_domain, firm_name, set_by)
    values (v_firm.company_number, v_firm.google_place_id, v_firm.website_domain, v_firm.name, p_actor);
  end if;
end $$;

-- The two other guards keep a door for reset_simulation, because their rows (status history, profile
-- at first contact) must stay undeletable in every other moment, also for a simulated call.
-- The door is limited by the row itself, so setting the switch by hand opens nothing real:
--   * a status change can go only when it belongs to a call that is simulated;
--   * a profile snapshot can go only when the firm has no call that is not simulated.
-- Rewritten so that a missing setting is plainly "closed" (it already was; now it is explicit).
create or replace function status_change_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('capzy.simulation_reset', true), '') = 'on'
     and old.call_id is not null
     and exists (select 1 from sales_call c where c.id = old.call_id and c.is_simulated is true) then
    return old;
  end if;
  raise exception '% on % is not allowed: this record is permanent', tg_op, tg_table_name;
end $$;

create or replace function firm_profile_snapshot_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('capzy.simulation_reset', true), '') = 'on'
     and not exists (select 1 from sales_call c where c.firm_id = old.firm_id and c.is_simulated is not true) then
    return old;
  end if;
  raise exception '% on % is not allowed: this record is permanent', tg_op, tg_table_name;
end $$;

-- reset_simulation: the same steps; the restored status is labelled "not simulated" again.
-- (The firm_status guard above decides by itself what may change; the setting no longer matters to it.)
create or replace function reset_simulation(p_group_id uuid) returns jsonb language plpgsql as $$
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
  perform set_config('capzy.simulation_reset', 'on', true);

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

revoke execute on all functions in schema public from anon, authenticated, public;
grant execute on all functions in schema public to service_role;
