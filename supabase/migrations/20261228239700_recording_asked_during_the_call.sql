-- The recording question is asked DURING the call (script step 3), not before pressing Call.
-- Until now start_call had to be given 'agreed' or 'refused' up front.
--
-- From here on:
--   * sales_call.recording can be 'not_asked': the call was opened and the question is still to come.
--     start_call accepts it ('agreed' and 'refused' are still accepted: the list simulation and
--     older callers use them);
--   * set_recording(call, actor, answer) saves the answer: only while the call is open, only by the
--     person who holds the call, only from 'not_asked' to 'agreed' or 'refused', once. The same
--     answer again changes nothing; a different answer raises recording_already_answered. The answer
--     is written to the history (status_change, event 'recording_answered') in the same transaction;
--   * the guard on sales_call lets exactly this one change of the column through and no other;
--   * a call closed while still 'not_asked' counts as NOT recorded: receive_transcript already
--     accepts a transcript only for 'agreed', and record_result now flags "notes missing" for every
--     call that is not 'agreed' and has no notes (before: only for 'refused').
-- Additive: one value in a check, one column, one function, new bodies for the guard and record_result.

alter table sales_call drop constraint sales_call_recording_check;
alter table sales_call add constraint sales_call_recording_check check (recording in ('agreed', 'refused', 'not_asked'));

-- What a history row is about, when the event needs a word more (here: the answer).
alter table status_change add column detail text;

create or replace function sales_call_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if current_user = 'capzy_simulation_reset' and old.is_simulated is true then
      return old;
    end if;
    raise exception 'DELETE on sales_call is not allowed: a call is a permanent record';
  end if;

  if old.ended_at is not null then
    raise exception 'UPDATE on sales_call is not allowed: this call is closed and its record is permanent';
  end if;
  if new.id is distinct from old.id
     or new.firm_id is distinct from old.firm_id
     or new.actor is distinct from old.actor
     or new.script_version is distinct from old.script_version
     or new.number_checked is distinct from old.number_checked
     or new.is_simulated is distinct from old.is_simulated
     or new.started_at is distinct from old.started_at then
    raise exception 'UPDATE on sales_call is not allowed: who, which firm, which script, when and how a call started are permanent';
  end if;
  -- The recording answer: given once, during the call. Never taken back, never changed.
  if new.recording is distinct from old.recording
     and not (old.recording = 'not_asked' and new.recording in ('agreed', 'refused')) then
    raise exception 'UPDATE on sales_call is not allowed: the recording answer is permanent once given';
  end if;
  if new.auto_run is distinct from old.auto_run and not (new.auto_run and new.is_simulated) then
    raise exception 'UPDATE on sales_call is not allowed: auto_run can only be switched on, for a simulated call';
  end if;
  return new;
end $$;

-- Errors: call_not_found, not_your_call, call_closed, recording_already_answered, answer_not_allowed.
create function set_recording(p_call_id uuid, p_actor text, p_answer text) returns void language plpgsql as $$
declare
  v_firm_id uuid;
  v_call sales_call%rowtype;
  v_status text;
begin
  if p_answer is null or p_answer not in ('agreed', 'refused') then raise exception 'answer_not_allowed'; end if;

  -- Compare and set in one statement: of two answers sent together, one finds 'not_asked'.
  update sales_call
     set recording = p_answer
   where id = p_call_id and actor = p_actor and ended_at is null and recording = 'not_asked'
  returning firm_id into v_firm_id;

  if not found then
    select * into v_call from sales_call where id = p_call_id;
    if not found then raise exception 'call_not_found'; end if;
    if v_call.actor <> p_actor then raise exception 'not_your_call'; end if;
    if v_call.recording = p_answer then return; end if;
    if v_call.recording <> 'not_asked' then raise exception 'recording_already_answered' using hint = v_call.recording; end if;
    raise exception 'call_closed';
  end if;

  select status into v_status from firm_status where firm_id = v_firm_id;
  insert into status_change (firm_id, from_status, to_status, event, actor, call_id, detail)
  values (v_firm_id, v_status, coalesce(v_status, 'new'), 'recording_answered', p_actor, p_call_id, p_answer);
end $$;

-- record_result: the body of 20261228233000. One change: "notes missing" for every call that is
-- not 'agreed' (so also 'not_asked'), not only for 'refused'.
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
  perform lock_practice(v_firm_id);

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
         notes_missing = (v_call.recording <> 'agreed' and p_notes is null and p_main_doubt is null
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

revoke execute on function set_recording(uuid, text, text) from anon, authenticated, public;
grant execute on function set_recording(uuid, text, text) to service_role;
