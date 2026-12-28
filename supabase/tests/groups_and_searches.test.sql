-- One group per city and number, and one running search per city. Both are unique rules of the
-- tables, so a button pressed twice, or two people at once, end with one group and one search.
--
-- Fixture, all made-up and rolled back at the end:
--   places  'zzpgtap-place-1' and 'zzpgtap-place-9' (not real place names)
--   firms   ...0a4-...01 to ...03; list rules version -9001
begin;
select plan(22);

insert into public.list_rules_version (version, settings, approved_by)
values (-9001, '{}'::jsonb, 'pgtap');
insert into public.firm (id, name, company_number) values
  ('00000000-0000-0000-00a4-000000000001', 'Pgtap Made-up One', 'ZZPGTAP401'),
  ('00000000-0000-0000-00a4-000000000002', 'Pgtap Made-up Two', 'ZZPGTAP402'),
  ('00000000-0000-0000-00a4-000000000003', 'Pgtap Made-up Three', 'ZZPGTAP403');

-- Groups: the table ------------------------------------------------------------------------------
select lives_ok(
  $$insert into public.firm_group (city_key, seq, rules_version, created_by)
    values ('zzpgtap-place-9', 1, -9001, 'pgtap')$$,
  'group 1 of a place is saved'
);
select throws_ok(
  $$insert into public.firm_group (city_key, seq, rules_version, created_by)
    values ('zzpgtap-place-9', 1, -9001, 'pgtap')$$,
  '23505', null,
  'a second group 1 of the same place is refused by the table'
);
select lives_ok(
  $$insert into public.firm_group (city_key, seq, rules_version, created_by)
    values ('zzpgtap-place-9', 2, -9001, 'pgtap')$$,
  'group 2 of the same place is saved'
);

-- Groups: create_group ---------------------------------------------------------------------------
select lives_ok(
  $$select public.create_group('zzpgtap-place-1', 1, -9001, 'pgtap', null,
      '[{"firm_id": "00000000-0000-0000-00a4-000000000001", "position": 1, "slot": "solo",
         "reason": "pgtap"},
        {"firm_id": "00000000-0000-0000-00a4-000000000002", "position": 2, "slot": "small_team",
         "reason": "pgtap"}]'::jsonb)$$,
  'create_group saves group 1 with its members'
);
select is(
  (select count(*)::int from public.group_member m
    join public.firm_group g on g.id = m.group_id where g.city_key = 'zzpgtap-place-1'),
  2,
  'both members are saved with the group'
);
select throws_ok(
  $$select public.create_group('zzpgtap-place-1', 1, -9001, 'pgtap', null,
      '[{"firm_id": "00000000-0000-0000-00a4-000000000003", "position": 1, "slot": "solo",
         "reason": "pgtap"}]'::jsonb)$$,
  '23505', null,
  'the same group number pressed twice: the second is refused, one group stays'
);
select throws_like(
  $$select public.create_group('zzpgtap-place-1', 3, -9001, 'pgtap', null, '[]'::jsonb)$$,
  'unexpected_seq%',
  'a group number that skips one is refused'
);
select throws_like(
  $$select public.create_group('zzpgtap-place-1', 2, -9001, 'pgtap', null,
      '[{"firm_id": "00000000-0000-0000-00a4-000000000001", "position": 1, "slot": "solo",
         "reason": "pgtap"}]'::jsonb)$$,
  'member_not_allowed%',
  'a firm that is already in a group cannot be put in the next one'
);
select is(
  (select count(*)::int from public.firm_group where city_key = 'zzpgtap-place-1'),
  1,
  'a refused group leaves nothing behind: the place still has one group'
);
select throws_ok(
  $$insert into public.group_member (group_id, firm_id, position, slot, reason)
    select id, '00000000-0000-0000-00a4-000000000003', 1, 'solo', 'pgtap'
    from public.firm_group where city_key = 'zzpgtap-place-1'$$,
  '23505', null,
  'two firms cannot hold the same place in a group'
);

-- One list per firm, one place per practice ------------------------------------------------------
insert into public.firm_group (id, city_key, seq, rules_version, is_demo, created_by) values
  ('00000000-0000-0000-00a4-0000000000b1', 'zzpgtap-place-7', 1, -9001, false, 'pgtap'),
  ('00000000-0000-0000-00a4-0000000000b2', 'zzpgtap-place-7', 1, -9001, true, 'pgtap');
select throws_ok(
  $$insert into public.group_member (group_id, firm_id, position, slot, reason)
    values ('00000000-0000-0000-00a4-0000000000b1', '00000000-0000-0000-00a4-000000000001', 1, 'solo', 'pgtap')$$,
  '23505', null,
  'the table itself refuses a second non-demo list for a firm, also for a direct insert'
);
select lives_ok(
  $$insert into public.group_member (group_id, firm_id, position, slot, reason)
    values ('00000000-0000-0000-00a4-0000000000b2', '00000000-0000-0000-00a4-000000000001', 1, 'solo', 'pgtap')$$,
  'a demo list may repeat a firm'
);
select throws_like(
  $$update public.firm_group set is_demo = false where id = '00000000-0000-0000-00a4-0000000000b2'$$,
  '%cannot change between demo and not demo%',
  'a demo list cannot be turned into a real one afterwards'
);
insert into public.firm (id, name, company_number, practice_key) values
  ('00000000-0000-0000-00a4-000000000011', 'Pgtap Made-up Group Sister A', 'ZZPGTAP411', null),
  ('00000000-0000-0000-00a4-000000000012', 'Pgtap Made-up Group Sister B', 'ZZPGTAP412', null);
insert into public.firm_office (firm_id, postcode, address_key, source) values
  ('00000000-0000-0000-00a4-000000000011', 'ZZPGTAP', 'zzpgtap|4 made-up street', 'companies_house'),
  ('00000000-0000-0000-00a4-000000000012', 'ZZPGTAP', 'zzpgtap|4 made-up street', 'companies_house');
insert into public.fact (firm_id, key, status, value, source, source_url, fetched_at) values
  ('00000000-0000-0000-00a4-000000000011', 'ch.officers', 'found',
   '[{"name": "GROUPSON, Cat Made-up", "role": "director"}]'::jsonb, 'companies_house', 'https://pgtap.invalid/a', now()),
  ('00000000-0000-0000-00a4-000000000012', 'ch.officers', 'found',
   '[{"name": "GROUPSON, Cat Made-up", "role": "director"}]'::jsonb, 'companies_house', 'https://pgtap.invalid/b', now());
select throws_like(
  $$select public.create_group('zzpgtap-place-8', 1, -9001, 'pgtap', null,
      '[{"firm_id": "00000000-0000-0000-00a4-000000000011", "position": 1, "slot": "solo", "reason": "pgtap"},
        {"firm_id": "00000000-0000-0000-00a4-000000000012", "position": 2, "slot": "solo", "reason": "pgtap"}]'::jsonb)$$,
  'member_not_allowed%same practice%',
  'two sister companies of one practice cannot both be put in a list'
);
select lives_ok(
  $$select public.create_group('zzpgtap-place-8', 1, -9001, 'pgtap', null,
      '[{"firm_id": "00000000-0000-0000-00a4-000000000011", "position": 1, "slot": "solo", "reason": "pgtap"}]'::jsonb)$$,
  'one of the two can'
);
select throws_like(
  $$select public.create_group('zzpgtap-place-8', 2, -9001, 'pgtap', null,
      '[{"firm_id": "00000000-0000-0000-00a4-000000000012", "position": 1, "slot": "solo", "reason": "pgtap"}]'::jsonb)$$,
  'member_not_allowed%same practice%',
  'and then its sister cannot be put in the next list'
);

-- Searches -----------------------------------------------------------------------------------
select lives_ok(
  $$insert into public.search_run (city_key, city_label, started_by) values ('zzpgtap-place-1', 'Pgtap Place', 'pgtap')$$,
  'a search of a place starts, running'
);
select throws_ok(
  $$insert into public.search_run (city_key, city_label, started_by) values ('zzpgtap-place-1', 'Pgtap Place', 'pgtap')$$,
  '23505', null,
  'a second running search of the same place is refused by the table'
);
select lives_ok(
  $$insert into public.search_run (city_key, city_label, started_by) values ('zzpgtap-place-9', 'Pgtap Other', 'pgtap')$$,
  'another place can be searched at the same time'
);
update public.search_run set status = 'done', finished_at = now()
where city_key = 'zzpgtap-place-1';
select lives_ok(
  $$insert into public.search_run (city_key, city_label, started_by) values ('zzpgtap-place-1', 'Pgtap Place', 'pgtap')$$,
  'once the first search is done, the place can be searched again'
);
select throws_ok(
  $$update public.search_run set status = 'running'
    where city_key = 'zzpgtap-place-1' and status = 'done'$$,
  '23505', null,
  'a finished search cannot be set running next to the one that runs'
);

select throws_ok(
  $$insert into public.search_run (city_key, city_label) values ('zzpgtap-place-6', 'Pgtap Nameless')$$,
  '23502', null,
  'a search cannot be saved without the name of who started it'
);

select * from finish();
rollback;
