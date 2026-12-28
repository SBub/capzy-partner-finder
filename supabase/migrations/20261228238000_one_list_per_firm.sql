-- "A firm is in at most one list" and "one practice takes one place" were checked only inside
-- create_group (the first) or only in TypeScript (the second). Any other writer could put a firm
-- into a second list, and create_group accepted two sister companies.
--
-- From here on:
--   * the table itself refuses a second non-demo list for a firm: group_member carries is_demo,
--     always copied from its group by a trigger, and a unique index covers the non-demo rows.
--     Demo lists may still repeat firms. A group cannot change between demo and not demo.
--   * create_group refuses two firms of one practice in the same list, and a firm whose sister
--     company already has a place in a list. The practice is worked out by practice_firms()
--     (20261228233000), from the rows.
-- Additive: one column, one index, two functions, two triggers, a new body for create_group.

alter table group_member add column is_demo boolean not null default false;
update group_member m set is_demo = g.is_demo from firm_group g where g.id = m.group_id and m.is_demo is distinct from g.is_demo;

create function group_member_copy_is_demo() returns trigger language plpgsql as $$
begin
  select g.is_demo into new.is_demo from firm_group g where g.id = new.group_id;
  return new;
end $$;
create trigger group_member_copy_is_demo before insert or update on group_member
  for each row execute function group_member_copy_is_demo();

create function firm_group_is_demo_fixed() returns trigger language plpgsql as $$
begin
  if new.is_demo is distinct from old.is_demo then
    raise exception 'UPDATE on firm_group is not allowed: a list cannot change between demo and not demo';
  end if;
  return new;
end $$;
create trigger firm_group_is_demo_fixed before update of is_demo on firm_group
  for each row execute function firm_group_is_demo_fixed();

create unique index group_member_one_list_per_firm_idx on group_member (firm_id) where not is_demo;

create or replace function create_group(
  p_city_key text, p_seq int, p_rules_version int, p_actor text, p_note text, p_members jsonb
) returns uuid language plpgsql as $$
declare
  v_group_id uuid;
  v_last int;
  v_bad uuid;
  v_other uuid;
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

revoke execute on function group_member_copy_is_demo(), firm_group_is_demo_fixed() from anon, authenticated, public;
grant execute on function group_member_copy_is_demo(), firm_group_is_demo_fixed() to service_role;
