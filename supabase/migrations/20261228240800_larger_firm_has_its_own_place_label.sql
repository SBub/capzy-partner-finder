-- A larger firm in a list is saved as a larger firm.
--
-- The product decision stays: a larger firm is NOT left out; it competes with the small teams for
-- the team places. What was wrong is the label: its place was saved with slot "small_team".
-- From list rules version 4 the app saves such a place as "larger_firm" (src/lib/pick/rules.ts).
-- Here the table learns the new value, and create_group refuses a mislabel in either direction, so
-- it cannot come back through any caller: a firm the tool labels "larger firm" can only take a
-- place saved as "larger_firm", and only such a firm can take one.
-- Lists made before this keep their rows as they are; nothing old is rewritten.
alter table group_member drop constraint group_member_slot_check;
alter table group_member add constraint group_member_slot_check
  check (slot in ('solo', 'small_team', 'larger_firm', 'not_confirmed'));

create or replace function create_group(
  p_city_key text, p_seq integer, p_rules_version integer, p_actor text, p_note text, p_members jsonb
) returns uuid language plpgsql as $$
declare
  v_group_id uuid;
  v_last int;
  v_bad uuid;
  v_other uuid;
  v_slot text;
begin
  if coalesce(trim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  if p_members is null or jsonb_typeof(p_members) <> 'array' then raise exception 'members_must_be_a_list'; end if;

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

  -- The place says what the firm is: "larger firm" and the larger_firm slot go together.
  select f.id, m->>'slot' into v_bad, v_slot
  from jsonb_array_elements(p_members) m
  join firm f on f.id = (m->>'firm_id')::uuid
  where (f.size_label = 'larger_firm') <> ((m->>'slot') = 'larger_firm')
  limit 1;
  if v_bad is not null then
    raise exception 'member_not_allowed: firm % cannot take a place saved as "%": a larger firm is saved as larger_firm, and only a larger firm is', v_bad, v_slot;
  end if;

  -- One practice, one place: no two sister companies in this list, and none whose sister
  -- already has a place in an earlier list.
  select p.firm_id, p.sister into v_bad, v_other
    from (
      select (m->>'firm_id')::uuid as firm_id, s as sister
        from jsonb_array_elements(p_members) m
       cross join lateral practice_firms((m->>'firm_id')::uuid) s
    ) p
   where p.sister <> p.firm_id
     and (exists (select 1 from jsonb_array_elements(p_members) m2 where (m2->>'firm_id')::uuid = p.sister)
          or exists (select 1 from group_member gm where gm.firm_id = p.sister and not gm.is_demo))
   limit 1;
  if v_bad is not null then
    raise exception 'member_not_allowed: firm % is of the same practice as firm %, which is in this list or in an earlier one', v_bad, v_other;
  end if;

  insert into group_member (group_id, firm_id, position, slot, reason)
  select v_group_id, (m->>'firm_id')::uuid, (m->>'position')::int, m->>'slot', m->>'reason'
  from jsonb_array_elements(p_members) m;

  return v_group_id;
end $$;
