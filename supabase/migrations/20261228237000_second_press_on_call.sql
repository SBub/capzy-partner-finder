-- What a second press on Call answers. Two corrections to start_call; everything else is the body
-- of 20261228233000, unchanged.
--
--   1. The same person pressing Call twice (a double click, a second tab) used to be let in as if
--      they were someone new: the first call was closed as "not recorded", a second call was opened
--      and the firm was flagged "notes missing", although nobody had abandoned anything.
--      Now they get their own open call back: the same id, nothing closed, nothing flagged.
--      "The same person" is the actor text; since the app sends name plus a person id (see
--      src/lib/auth), two people who typed the same name are two actors.
--   2. A firm whose own status is "do not contact" from a SIMULATED call (so no permanent record
--      exists) answered "firm_taken", which the screen words as "someone else is calling".
--      Now it answers "do_not_contact", like a real one.

create or replace function start_call(
  p_firm_id uuid, p_actor text, p_script_version int,
  p_number_checked boolean, p_recording text, p_is_simulated boolean default true
) returns uuid language plpgsql as $$
declare
  v_firm firm%rowtype;
  v_status text;
  v_call_id uuid;
  v_ids uuid[];
  v_other uuid;
  v_other_status text;
  v_own_status text;
begin
  if coalesce(trim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  if not exists (select 1 from firm where id = p_firm_id) then raise exception 'firm_not_found'; end if;

  -- One decision at a time per practice.
  v_ids := lock_practice(p_firm_id);
  select * into v_firm from firm where id = p_firm_id;
  if not found then raise exception 'firm_not_found'; end if;

  if v_firm.call_label = 'do_not_call' then raise exception 'do_not_call'; end if;
  if exists (select 1 from firm s where s.id = any (v_ids)
              and is_do_not_contact(s.company_number, s.google_place_id, s.website_domain)) then
    raise exception 'do_not_contact';
  end if;

  -- The firm's own status says "do not contact" without a permanent record: the result of a
  -- simulated call. Same answer as for a real one, not "someone else holds it".
  select s.status into v_own_status from firm_status s where s.firm_id = p_firm_id;
  if v_own_status = 'do_not_contact' then raise exception 'do_not_contact'; end if;

  -- The same person presses Call again (a double click, a second tab): they get their own open
  -- call back. No second call, nothing closed, no "notes missing". The hour starts again.
  select c.id into v_call_id from sales_call c
   where c.firm_id = p_firm_id and c.ended_at is null and c.actor = p_actor;
  if found then
    update firm_status
       set reserved_by = p_actor, reserved_until = now() + interval '1 hour'
     where firm_id = p_firm_id
       and (reserved_by is null or reserved_until < now() or reserved_by = p_actor);
    if found then return v_call_id; end if;
    v_call_id := null;
  end if;

  -- A sister company that someone holds right now: the practice is being called.
  select s.firm_id into v_other from firm_status s
   where s.firm_id = any (v_ids) and s.firm_id <> p_firm_id
     and s.reserved_by is not null and s.reserved_until > now()
   limit 1;
  if v_other is not null then
    raise exception 'firm_taken' using detail = v_other::text, hint = 'a sister company of the same practice is being called';
  end if;

  -- A sister company with a call back or an end result speaks for the practice: go there instead.
  select s.firm_id, s.status into v_other, v_other_status from firm_status s
   where s.firm_id = any (v_ids) and s.firm_id <> p_firm_id
     and s.status in ('call_back', 'joined', 'not_interested', 'do_not_contact')
   order by s.updated_at desc
   limit 1;
  if v_other is not null then
    raise exception 'practice_already_contacted' using detail = v_other::text, hint = v_other_status;
  end if;

  -- After "no answer" the practice can be called again, but not on the same day (UK time).
  select c.firm_id into v_other from status_change c
   where c.firm_id = any (v_ids)
     and c.event = 'result_saved' and c.to_status = 'no_answer'
     and (c.at at time zone 'Europe/London')::date = (now() at time zone 'Europe/London')::date
   limit 1;
  if v_other is not null then
    raise exception 'called_today' using detail = v_other::text;
  end if;

  update firm_status
     set reserved_by = p_actor, reserved_until = now() + interval '1 hour'
   where firm_id = p_firm_id
     and status in ('new', 'no_answer', 'call_back')
     and (reserved_by is null or reserved_until < now() or reserved_by = p_actor)
     and (status <> 'call_back' or callback_owner is null or callback_owner = p_actor)
  returning status into v_status;
  if not found then raise exception 'firm_taken' using detail = p_firm_id::text; end if;

  insert into firm_profile_snapshot (firm_id, snapshot)
  values (p_firm_id, jsonb_build_object(
    'firm', to_jsonb(v_firm),
    'facts', coalesce((
      select jsonb_object_agg(f.key, jsonb_build_object(
        'status', f.status, 'value', f.value, 'is_estimate', f.is_estimate,
        'source', f.source, 'source_url', f.source_url, 'quote', f.quote, 'fetched_at', f.fetched_at))
      from fact f where f.firm_id = p_firm_id and f.superseded_at is null and f.removed_at is null), '{}'::jsonb),
    'list_place', (
      select jsonb_build_object('group_id', g.id, 'city_key', g.city_key, 'seq', g.seq,
                                'rules_version', g.rules_version, 'position', m.position,
                                'slot', m.slot, 'reason', m.reason)
      from group_member m join firm_group g on g.id = m.group_id
      where m.firm_id = p_firm_id and not g.is_demo
      order by g.created_at desc limit 1)))
  on conflict (firm_id) do nothing;

  -- An earlier call left open (browser closed) on this firm or on a sister whose reservation
  -- has run out is closed as "not recorded". We do not guess its result: that firm is flagged
  -- "notes missing" and the closing is written to its own history. Nothing old is changed.
  with closed as (
    update sales_call c set ended_at = now(), result = 'not_recorded'
     where c.firm_id = any (v_ids) and c.ended_at is null
    returning c.id, c.actor, c.firm_id
  ), logged as (
    insert into status_change (firm_id, from_status, to_status, event, actor, call_id)
    select c.firm_id, s.status, s.status, 'call_closed_without_result', c.actor, c.id
      from closed c join firm_status s on s.firm_id = c.firm_id
    returning firm_id
  )
  update firm_status set notes_missing = true where firm_id in (select firm_id from logged);

  insert into sales_call (firm_id, actor, script_version, number_checked, recording, is_simulated)
  values (p_firm_id, p_actor, p_script_version, p_number_checked, p_recording, p_is_simulated)
  returning id into v_call_id;

  insert into status_change (firm_id, from_status, to_status, event, actor, call_id)
  values (p_firm_id, v_status, v_status, 'call_started', p_actor, v_call_id);

  return v_call_id;
end $$;

revoke execute on all functions in schema public from anon, authenticated, public;
grant execute on all functions in schema public to service_role;
