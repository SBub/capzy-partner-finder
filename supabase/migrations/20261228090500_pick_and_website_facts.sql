-- Two actions that must be all-or-nothing:
--   create_group        a group and its members are saved together, or not at all
--   save_website_facts  the old website facts are replaced by the new ones together with the size label

-- Creates group number p_seq for a city with its members, in one transaction.
-- p_members: [{ "firm_id": uuid, "position": int, "slot": "solo" | "small_team", "reason": text }]
-- A second call with the same (city, seq) fails on the unique constraint of firm_group (SQLSTATE 23505);
-- the caller then returns the group that already exists.
create function create_group(
  p_city_key text, p_seq int, p_rules_version int, p_actor text, p_note text, p_members jsonb
) returns uuid language plpgsql as $$
declare
  v_group_id uuid;
  v_last int;
  v_bad uuid;
begin
  if coalesce(trim(p_actor), '') = '' then raise exception 'actor_required'; end if;

  -- One group is created at a time, so two cities can never take the same firm together.
  perform pg_advisory_xact_lock(hashtext('create_group'));

  select coalesce(max(seq), 0) into v_last from firm_group where city_key = p_city_key and not is_demo;
  if p_seq > v_last + 1 or p_seq < 1 then
    raise exception 'unexpected_seq: the next group for this city is number %', v_last + 1;
  end if;

  insert into firm_group (city_key, seq, rules_version, is_demo, note, created_by)
  values (p_city_key, p_seq, p_rules_version, false, p_note, p_actor)
  returning id into v_group_id;

  -- Last line of defence, inside the same transaction as the insert.
  select f.id into v_bad
  from jsonb_array_elements(p_members) m
  join firm f on f.id = (m->>'firm_id')::uuid
  left join firm_status s on s.firm_id = f.id
  where is_do_not_contact(f.company_number, f.google_place_id, f.website_domain)
     or coalesce(s.status, 'new') <> 'new'
     or exists (select 1 from group_member gm join firm_group g on g.id = gm.group_id
                where gm.firm_id = f.id and not g.is_demo)
  limit 1;
  if v_bad is not null then
    raise exception 'member_not_allowed: firm % is do-not-contact, already contacted or already in a group', v_bad;
  end if;

  insert into group_member (group_id, firm_id, position, slot, reason)
  select v_group_id, (m->>'firm_id')::uuid, (m->>'position')::int, m->>'slot', m->>'reason'
  from jsonb_array_elements(p_members) m;

  return v_group_id;
end $$;

-- Replaces the current website facts of a firm and sets its size label, in one transaction.
-- p_facts: [{ key, status, value, source_url, quote, page_snapshot_id, fetched_at }]
create function save_website_facts(p_firm_id uuid, p_facts jsonb, p_size_label text)
returns void language plpgsql as $$
begin
  if exists (select 1 from jsonb_array_elements(p_facts) f
             where f->>'key' not like 'web.%' or f->>'key' = 'web.url') then
    raise exception 'only_website_facts';
  end if;

  update fact set superseded_at = now()
   where firm_id = p_firm_id and superseded_at is null
     and key in (select f->>'key' from jsonb_array_elements(p_facts) f);

  insert into fact (firm_id, key, status, value, is_estimate, source, source_url, quote, page_snapshot_id, fetched_at)
  select p_firm_id, f->>'key', f->>'status', nullif(f->'value', 'null'::jsonb), false, 'website',
         f->>'source_url', f->>'quote', (f->>'page_snapshot_id')::uuid, (f->>'fetched_at')::timestamptz
  from jsonb_array_elements(p_facts) f;

  update firm set size_label = p_size_label where id = p_firm_id;
end $$;

revoke execute on function create_group(text, int, int, text, text, jsonb) from anon, authenticated, public;
revoke execute on function save_website_facts(uuid, jsonb, text) from anon, authenticated, public;
grant execute on function create_group(text, int, int, text, text, jsonb) to service_role;
grant execute on function save_website_facts(uuid, jsonb, text) to service_role;
