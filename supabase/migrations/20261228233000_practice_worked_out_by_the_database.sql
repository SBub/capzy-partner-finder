-- "One practice, one call" no longer depends on the app having saved firm.practice_key.
--
-- What was wrong: the database looked only at the saved key. Two sister companies found by a
-- search that had not reached its last step (or a third company that joined a practice later)
-- had no key, so they were two unrelated firms to start_call: both could be called.
--
-- From here on the database works the practice out from the rows themselves, at the moment of
-- every decision, with the same rule as src/lib/pick/practice.ts:
--   two firms are one practice when they share an office address (firm_office.address_key) AND
--   a person among their current active officers or owners (facts ch.officers / ch.owners),
--   or when a person decided they are the same firm (firm_link.state = 'same').
--   The rule is followed from firm to firm, so A-B and B-C make A, B and C one practice.
-- firm.practice_key stays as a saved copy and still joins firms that carry the same key, so a
-- key the app saved is never ignored; but nothing needs it to be there.
-- tests/audit/practice-rule-agreement.test.ts checks that this rule and the TypeScript rule give
-- the same practices for a set of made-up cases.
--
-- The lock: every decision about a practice first takes one lock named after the SMALLEST firm id
-- of the practice. All sisters work out the same practice, so they ask for the same lock, with or
-- without a saved key. After waiting, the practice is worked out again; if its smallest id changed
-- meanwhile, that lock is taken too.
--
-- Additive: one index, new functions, and new bodies (same names and arguments) for practice_firms,
-- practice_statuses, start_call, record_result and start_simulated_call.

create index if not exists firm_office_address_key_idx on firm_office (address_key);

-- The same key for "SURNAME, First Middle" and "Mr First Middle Surname". Null when fewer than two
-- words are left. Mirrors personKey() in src/lib/pick/practice.ts: lower case, everything that is not a
-- letter, an apostrophe or a hyphen separates words, titles are dropped, the words are sorted.
create function person_key(p_name text) returns text language sql stable as $$
  select case when count(*) >= 2 then string_agg(t, ' ' order by t collate "C") end
    from regexp_split_to_table(lower(p_name), '[^[:alpha:]''-]+') as t
   where t <> '' and t not in ('mr', 'mrs', 'ms', 'miss', 'dr', 'prof', 'sir', 'dame');
$$;

-- The people a firm's current Companies House facts show as active officers or owners.
-- Mirrors peopleKeys(): only facts that are found, not replaced and not removed; companies acting
-- as officer or owner (role or kind says corporate, legal or company) are not people.
-- The facts hold active people only: the search leaves out resigned officers and ceased owners.
create function firm_person_keys(p_firm_id uuid) returns setof text language sql stable as $$
  select distinct k
    from (
      select person_key(e ->> 'name') as k
        from fact f
       cross join lateral jsonb_array_elements(case when jsonb_typeof(f.value) = 'array' then f.value else '[]'::jsonb end) e
       where f.firm_id = p_firm_id
         and f.key in ('ch.officers', 'ch.owners')
         and f.status = 'found' and f.superseded_at is null and f.removed_at is null
         and jsonb_typeof(e) = 'object' and jsonb_typeof(e -> 'name') = 'string'
         and (case when jsonb_typeof(e -> (case f.key when 'ch.officers' then 'role' else 'kind' end)) = 'string'
                   then e ->> (case f.key when 'ch.officers' then 'role' else 'kind' end) else '' end)
             !~* 'corporate|legal|^company$'
    ) x
   where k is not null;
$$;

-- The firms of the practice a firm belongs to, itself included. Worked out from the rows.
create or replace function practice_firms(p_firm_id uuid) returns setof uuid language plpgsql stable as $$
declare
  v_all uuid[] := array[p_firm_id];
  v_new uuid[] := array[p_firm_id];
  v_next uuid[];
begin
  loop
    with mine as materialized (
      select f.id as firm_id, k
        from unnest(v_new) as f(id) cross join lateral firm_person_keys(f.id) as k
    ), same_address as (
      select distinct o1.firm_id as src, o2.firm_id as id
        from firm_office o1
        join firm_office o2 on o2.address_key = o1.address_key
       where o1.firm_id = any (v_new) and o2.firm_id <> all (v_all)
         and exists (select 1 from mine m where m.firm_id = o1.firm_id)
    )
    select array_agg(distinct x.id) into v_next
      from (
        select c.id from same_address c
         where exists (select 1 from mine m where m.firm_id = c.src and m.k in (select firm_person_keys(c.id)))
        union all
        select case when l.firm_a = any (v_new) then l.firm_b else l.firm_a end
          from firm_link l
         where l.state = 'same' and (l.firm_a = any (v_new) or l.firm_b = any (v_new))
        union all
        select s.id from firm f join firm s on s.practice_key = f.practice_key
         where f.id = any (v_new) and f.practice_key is not null
      ) x
     where x.id <> all (v_all);
    exit when v_next is null;
    v_all := v_all || v_next;
    v_new := v_next;
  end loop;
  return query select unnest(v_all);
end $$;

-- Takes the lock of the practice and returns its firms, sorted. See the note at the top.
create function lock_practice(p_firm_id uuid) returns uuid[] language plpgsql as $$
declare
  v_ids uuid[];
  v_locked uuid;
begin
  for i in 1..5 loop
    select array_agg(x order by x) into v_ids from practice_firms(p_firm_id) x;
    exit when v_ids[1] is not distinct from v_locked;
    perform pg_advisory_xact_lock(hashtextextended('practice:' || v_ids[1]::text, 0));
    v_locked := v_ids[1];
  end loop;
  return v_ids;
end $$;

-- For the screens. Same columns as before; the practice of each asked firm is worked out once.
create or replace function practice_statuses(p_firm_ids uuid[])
returns table (asked_firm_id uuid, firm_id uuid, status text, changed_at timestamptz,
               reserved_by text, reserved_until timestamptz, practice_size int)
language sql stable as $$
  select a.id, top.firm_id, top.status, top.changed_at, held.reserved_by, held.reserved_until,
         coalesce(array_length(p.ids, 1), 1)
    from unnest(p_firm_ids) as a(id)
    cross join lateral (select array(select practice_firms(a.id)) as ids) p
    cross join lateral (
      select s.firm_id, s.status,
             (select max(c.at) from status_change c where c.firm_id = s.firm_id) as changed_at
        from firm_status s
       where s.firm_id = any (p.ids)
       order by changed_at desc nulls last, (s.firm_id = a.id) desc, s.firm_id
       limit 1) top
    left join lateral (
      select s.reserved_by, s.reserved_until
        from firm_status s
       where s.firm_id = any (p.ids)
         and s.reserved_by is not null and s.reserved_until > now()
       order by s.reserved_until desc
       limit 1) held on true;
$$;

-- Press Call. The body of 20261228200000 with two changes: the lock and the list of sister
-- companies come from lock_practice (worked out from the rows), not from the saved key.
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

-- Save the result of a call. The body of 20261228221000; only the lock changed.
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

-- "Simulate the list": as in 20261228220000, with the practice worked out from the rows.
create or replace function start_simulated_call(p_firm_id uuid, p_actor text, p_script_version int) returns uuid language plpgsql as $$
declare
  v_call_id uuid;
  v_ids uuid[];
begin
  v_ids := lock_practice(p_firm_id);
  if exists (select 1 from sales_call c where c.firm_id = any (v_ids)) then
    raise exception 'already_called';
  end if;
  v_call_id := start_call(p_firm_id, p_actor, p_script_version, false, 'agreed', true);
  update sales_call set auto_run = true where id = v_call_id;
  return v_call_id;
end $$;

revoke execute on all functions in schema public from anon, authenticated, public;
grant execute on all functions in schema public to service_role;
