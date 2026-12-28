-- The unit we contact is the PRACTICE: one practice can be several companies at one address
-- run by the same people. Until now the call rules looked at one company only, so two people
-- could call two sister companies. From here on every decision is taken for the practice.
--
--   firm.practice_key   which practice a firm belongs to. Written only by set_practice_keys
--                       (called from refreshPracticeKeys in src/lib/pick, which holds the one
--                       rule for "same practice"). Empty means: the firm is a practice by itself.
--   State is never moved between firms. History stays on the firm that was called; the
--   functions below read the state of all firms that carry the same key at the moment of
--   the decision. So when a practice later merges or splits, nothing has to be rewritten.
--
-- Additive only: one new column, one index, new functions, and new bodies for start_call
-- and record_result with unchanged signatures.

alter table firm add column practice_key text;
create index firm_practice_key_idx on firm (practice_key) where practice_key is not null;

create function practice_key_of(p_firm_id uuid) returns text language sql stable as $$
  select coalesce(practice_key, id::text) from firm where id = p_firm_id;
$$;

-- The firms of the practice a firm belongs to, itself included.
create function practice_firms(p_firm_id uuid) returns setof uuid language sql stable as $$
  select p_firm_id
  union
  select s.id from firm f join firm s on s.practice_key = f.practice_key
   where f.id = p_firm_id and f.practice_key is not null;
$$;

-- Saves the practice keys worked out by the app. p_keys: [{ "firm_id": uuid, "key": text }].
-- A key equal to the firm's own id is saved as empty. Only rows that differ are written,
-- so a second run changes nothing. Returns how many firms changed.
create function set_practice_keys(p_keys jsonb) returns int language plpgsql as $$
declare v_changed int;
begin
  update firm f
     set practice_key = k.key
    from (select (e->>'firm_id')::uuid as firm_id,
                 nullif(e->>'key', e->>'firm_id') as key
            from jsonb_array_elements(p_keys) e) k
   where f.id = k.firm_id and f.practice_key is distinct from k.key;
  get diagnostics v_changed = row_count;
  return v_changed;
end $$;

-- True when any firm of the practice is on the "do not contact" list. The list itself is unchanged.
create function practice_is_do_not_contact(p_firm_id uuid) returns boolean language sql stable as $$
  select exists (
    select 1 from firm s
     where s.id in (select practice_firms(p_firm_id))
       and is_do_not_contact(s.company_number, s.google_place_id, s.website_domain));
$$;

-- For the screens: for each firm asked about, the firm of its practice that speaks for it.
-- That is the sister with the most recent status change; without any change, the firm itself.
--   asked_firm_id  the firm that was asked about
--   firm_id        the firm that holds the state (may be the same)
--   status         that firm's status
--   changed_at     time of its last status change, or null when nothing ever happened
--   reserved_by / reserved_until   a live reservation anywhere in the practice, else null
--   practice_size  how many firms the practice has
create function practice_statuses(p_firm_ids uuid[])
returns table (asked_firm_id uuid, firm_id uuid, status text, changed_at timestamptz,
               reserved_by text, reserved_until timestamptz, practice_size int)
language sql stable as $$
  select a.id, top.firm_id, top.status, top.changed_at, held.reserved_by, held.reserved_until,
         (select count(*)::int from practice_firms(a.id))
    from unnest(p_firm_ids) as a(id)
    cross join lateral (
      select s.firm_id, s.status,
             (select max(c.at) from status_change c where c.firm_id = s.firm_id) as changed_at
        from firm_status s
       where s.firm_id in (select practice_firms(a.id))
       order by changed_at desc nulls last, (s.firm_id = a.id) desc, s.firm_id
       limit 1) top
    left join lateral (
      select s.reserved_by, s.reserved_until
        from firm_status s
       where s.firm_id in (select practice_firms(a.id))
         and s.reserved_by is not null and s.reserved_until > now()
       order by s.reserved_until desc
       limit 1) held on true;
$$;

create function practice_status(p_firm_id uuid)
returns table (asked_firm_id uuid, firm_id uuid, status text, changed_at timestamptz,
               reserved_by text, reserved_until timestamptz, practice_size int)
language sql stable as $$
  select * from practice_statuses(array[p_firm_id]);
$$;

-- Press Call. Same signature and same records as before; the checks now cover the practice.
--
-- Why two people cannot both get in: the first thing the function does is take a lock that
-- belongs to the practice (pg_advisory_xact_lock on its key). The lock is held until the
-- transaction ends, so two presses on two sister companies run one after the other, and the
-- second one sees everything the first one saved. A lock is used instead of one clever UPDATE
-- because the decision reads several rows of several firms (reservations, open calls, today's
-- history, the do-not-contact list); no single row exists that both presses would change.
--
-- Errors:  firm_taken                 someone holds this firm or a sister (detail: that firm's id)
--          called_today               "no answer" was saved for the practice today (detail: firm id)
--          do_not_contact             the firm or a sister is on the list
--          practice_already_contacted a sister already has a call back, or an end result
--                                     (detail: that firm's id, hint: its status)
create or replace function start_call(
  p_firm_id uuid, p_actor text, p_script_version int,
  p_number_checked boolean, p_recording text, p_is_simulated boolean default true
) returns uuid language plpgsql as $$
declare
  v_firm firm%rowtype;
  v_status text;
  v_call_id uuid;
  v_key text;
  v_other uuid;
  v_other_status text;
begin
  if coalesce(trim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  select * into v_firm from firm where id = p_firm_id;
  if not found then raise exception 'firm_not_found'; end if;

  -- One decision at a time per practice. If the key changed while we waited, take the new one as well.
  v_key := coalesce(v_firm.practice_key, v_firm.id::text);
  perform pg_advisory_xact_lock(hashtext('practice:' || v_key));
  select * into v_firm from firm where id = p_firm_id;
  if coalesce(v_firm.practice_key, v_firm.id::text) <> v_key then
    v_key := coalesce(v_firm.practice_key, v_firm.id::text);
    perform pg_advisory_xact_lock(hashtext('practice:' || v_key));
  end if;

  if v_firm.call_label = 'do_not_call' then raise exception 'do_not_call'; end if;
  if practice_is_do_not_contact(p_firm_id) then raise exception 'do_not_contact'; end if;

  -- A sister company that someone holds right now: the practice is being called.
  select s.firm_id into v_other from firm_status s
   where s.firm_id in (select practice_firms(p_firm_id)) and s.firm_id <> p_firm_id
     and s.reserved_by is not null and s.reserved_until > now()
   limit 1;
  if v_other is not null then
    raise exception 'firm_taken' using detail = v_other::text, hint = 'a sister company of the same practice is being called';
  end if;

  -- A sister company with a call back or an end result speaks for the practice: go there instead.
  select s.firm_id, s.status into v_other, v_other_status from firm_status s
   where s.firm_id in (select practice_firms(p_firm_id)) and s.firm_id <> p_firm_id
     and s.status in ('call_back', 'joined', 'not_interested', 'do_not_contact')
   order by s.updated_at desc
   limit 1;
  if v_other is not null then
    raise exception 'practice_already_contacted' using detail = v_other::text, hint = v_other_status;
  end if;

  -- After "no answer" the practice can be called again, but not on the same day (UK time).
  select c.firm_id into v_other from status_change c
   where c.firm_id in (select practice_firms(p_firm_id))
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
     where c.firm_id in (select practice_firms(p_firm_id)) and c.ended_at is null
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

-- Save the result of a call. Unchanged for the caller: the result, the status and the history
-- are written on the firm that was called. The only addition is the practice lock, taken first,
-- so that a press on Call for a sister company never reads a half-saved result.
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
         reserved_by = null, reserved_until = null,
         callback_at = case when p_result = 'call_back' then p_callback_at end,
         callback_owner = case when p_result = 'call_back' then p_actor end,
         notes_missing = (v_call.recording = 'refused' and p_notes is null and p_main_doubt is null
                          and p_result not in ('no_answer'))
   where firm_id = v_call.firm_id;

  insert into status_change (firm_id, from_status, to_status, event, actor, call_id)
  values (v_call.firm_id, v_from, p_result, 'result_saved', p_actor, p_call_id);

  if p_result = 'do_not_contact' then
    select * into v_firm from firm where id = v_call.firm_id;
    insert into do_not_contact (company_number, google_place_id, website_domain, firm_name, set_by)
    values (v_firm.company_number, v_firm.google_place_id, v_firm.website_domain, v_firm.name, p_actor);
  end if;
end $$;

revoke execute on function practice_key_of(uuid), practice_firms(uuid), set_practice_keys(jsonb),
  practice_is_do_not_contact(uuid), practice_statuses(uuid[]), practice_status(uuid) from anon, authenticated, public;
grant execute on function practice_key_of(uuid), practice_firms(uuid), set_practice_keys(jsonb),
  practice_is_do_not_contact(uuid), practice_statuses(uuid[]), practice_status(uuid) to service_role;
