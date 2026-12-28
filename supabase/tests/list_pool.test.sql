-- list_pool: what the list rules read about the firms of one city, in one request. It must leave out
-- old and removed facts, facts nobody asked for, example lists, and links a person called different.
--
-- Fixture, all made-up and rolled back at the end:
--   places  'zzpgtap-pool-1' (firms 1 to 4), 'zzpgtap-pool-2' (firm 5), 'zzpgtap-pool-none' (nothing)
--   firms   ...0b7-...01 to ...05; list rules version -9007
begin;
select plan(17);

insert into public.list_rules_version (version, settings, approved_by)
values (-9007, '{}'::jsonb, 'pgtap');
insert into public.firm (id, name, company_number) values
  ('00000000-0000-0000-00b7-000000000001', 'Pgtap Made-up One', 'ZZPGTAP701'),
  ('00000000-0000-0000-00b7-000000000002', 'Pgtap Made-up Two', 'ZZPGTAP702'),
  ('00000000-0000-0000-00b7-000000000003', 'Pgtap Made-up Three', 'ZZPGTAP703'),
  ('00000000-0000-0000-00b7-000000000004', 'Pgtap Made-up Four', 'ZZPGTAP704'),
  ('00000000-0000-0000-00b7-000000000005', 'Pgtap Made-up Five', 'ZZPGTAP705');
insert into public.pool_member (city_key, firm_id) values
  ('zzpgtap-pool-1', '00000000-0000-0000-00b7-000000000003'),
  ('zzpgtap-pool-1', '00000000-0000-0000-00b7-000000000001'),
  ('zzpgtap-pool-1', '00000000-0000-0000-00b7-000000000004'),
  ('zzpgtap-pool-1', '00000000-0000-0000-00b7-000000000002'),
  ('zzpgtap-pool-2', '00000000-0000-0000-00b7-000000000005');

insert into public.fact (firm_id, key, status, value, source, source_url, fetched_at, superseded_at, removed_at) values
  ('00000000-0000-0000-00b7-000000000001', 'zzpgtap.current', 'found', '{"n": 1}', 'companies_house',
   'https://pgtap-source.example/', now(), null, null),
  ('00000000-0000-0000-00b7-000000000001', 'zzpgtap.old', 'found', '"old"', 'companies_house',
   'https://pgtap-source.example/', now(), now(), null),
  ('00000000-0000-0000-00b7-000000000001', 'zzpgtap.removed', 'found', '"removed"', 'companies_house',
   'https://pgtap-source.example/', now(), null, now()),
  ('00000000-0000-0000-00b7-000000000001', 'zzpgtap.not_asked', 'found', '"not asked"', 'companies_house',
   'https://pgtap-source.example/', now(), null, null);

insert into public.firm_office (id, firm_id, postcode, address_key, source) values
  ('00000000-0000-0000-00b7-0000000000f2', '00000000-0000-0000-00b7-000000000001', 'ZZ99 9ZZ', 'zzpgtap first by key', 'companies_house'),
  ('00000000-0000-0000-00b7-0000000000f1', '00000000-0000-0000-00b7-000000000001', 'ZZ99 9ZZ', 'zzpgtap second by key', 'companies_house');

insert into public.firm_link (firm_a, firm_b, matched_on, state) values
  ('00000000-0000-0000-00b7-000000000001', '00000000-0000-0000-00b7-000000000002', '{pgtap}', 'same'),
  ('00000000-0000-0000-00b7-000000000001', '00000000-0000-0000-00b7-000000000003', '{pgtap}', 'possible'),
  ('00000000-0000-0000-00b7-000000000001', '00000000-0000-0000-00b7-000000000004', '{pgtap}', 'different');

insert into public.firm_group (id, city_key, seq, rules_version, is_demo, created_by) values
  ('00000000-0000-0000-00b7-0000000000a1', 'zzpgtap-pool-1', 1, -9007, false, 'pgtap'),
  ('00000000-0000-0000-00b7-0000000000a2', 'zzpgtap-pool-1', 1, -9007, true, 'pgtap');
insert into public.group_member (group_id, firm_id, position, slot, reason) values
  ('00000000-0000-0000-00b7-0000000000a1', '00000000-0000-0000-00b7-000000000002', 1, 'solo', 'pgtap'),
  ('00000000-0000-0000-00b7-0000000000a2', '00000000-0000-0000-00b7-000000000003', 1, 'solo', 'pgtap');

update public.firm_status set status = 'no_answer'
 where firm_id = '00000000-0000-0000-00b7-000000000002';
-- The database makes a status row with every firm and refuses to delete one. To see a firm without
-- one, the guards are off for this single statement, inside a transaction that is rolled back.
set local session_replication_role = replica;
delete from public.firm_status where firm_id = '00000000-0000-0000-00b7-000000000004';
set local session_replication_role = origin;

insert into public.existing_partner (company_number, website_domain, added_by)
values ('ZZPGTAP790', 'zzpgtap-partner.example', 'pgtap');

create temp table answer as
  select public.list_pool('zzpgtap-pool-1',
    array['zzpgtap.current', 'zzpgtap.old', 'zzpgtap.removed']) as pool;
create temp table item as
  select right(f ->> 'id', 1)::int as n, f as firm
    from answer, jsonb_array_elements(pool -> 'firms') f;

-- Which firms ------------------------------------------------------------------------------------
select is(
  (select string_agg(right(f.value ->> 'id', 1), ',' order by f.ordinality)
     from answer, jsonb_array_elements(pool -> 'firms') with ordinality f),
  '1,2,3,4',
  'only the firms of the asked city come back, in the order of their id'
);
select is(
  public.list_pool('zzpgtap-pool-none', array['zzpgtap.current']) -> 'firms',
  '[]'::jsonb,
  'a city nobody searched has an empty list of firms, not null'
);
select ok(
  (select bool_and(jsonb_typeof(pool -> k) = 'array') from answer, unnest(array['firms', 'partners', 'blocked']) k),
  'firms, partners and blocked are all lists'
);
select ok(
  (select pool -> 'partners' @> '[{"company_number": "ZZPGTAP790", "website_domain": "zzpgtap-partner.example"}]' from answer),
  'a partner comes with its company number and its website'
);

-- Facts ------------------------------------------------------------------------------------------
select is(
  (select firm -> 'facts' from item where n = 1),
  '{"zzpgtap.current": {"key": "zzpgtap.current", "status": "found", "value": {"n": 1}}}'::jsonb,
  'a superseded fact, a removed fact and a fact nobody asked for are left out'
);
select is(
  (select firm -> 'facts' from item where n = 2),
  '{}'::jsonb,
  'a firm without facts has an empty object'
);
select ok(
  (select pool::text not like '%quote%' and pool::text not like '%source%' from answer),
  'nothing carries a quote or a source address'
);

-- Offices and links ------------------------------------------------------------------------------
select is(
  (select firm -> 'address_keys' from item where n = 1),
  '["zzpgtap second by key", "zzpgtap first by key"]'::jsonb,
  'office addresses come in the order of the office id'
);
select is(
  (select firm -> 'same_as' from item where n = 1),
  '["00000000-0000-0000-00b7-000000000002"]'::jsonb,
  'a "same" link counts for its first firm'
);
select is(
  (select firm -> 'same_as' from item where n = 2),
  '["00000000-0000-0000-00b7-000000000001"]'::jsonb,
  'and for its second firm'
);
select is(
  (select (firm -> 'possible_same_as')::text from item where n = 1),
  '["00000000-0000-0000-00b7-000000000003"]',
  'a "possible" link counts for its first firm, and is kept apart from "same"'
);
select is(
  (select firm -> 'possible_same_as' from item where n = 3),
  '["00000000-0000-0000-00b7-000000000001"]'::jsonb,
  'and for its second firm'
);
select is(
  (select jsonb_build_array(firm -> 'same_as', firm -> 'possible_same_as') from item where n = 4),
  '[[], []]'::jsonb,
  'a link a person called different counts for neither'
);

-- Lists and status -------------------------------------------------------------------------------
select is(
  (select string_agg(n::text, ',' order by n) from item where (firm ->> 'in_earlier_group')::boolean),
  '2',
  'a member of a real list is in an earlier group, a member of an example list is not'
);
select is(
  (select firm ->> 'status' from item where n = 2),
  'no_answer',
  'the saved status comes with the firm'
);
select is(
  (select firm ->> 'status' from item where n = 4),
  'new',
  'a firm without a status row is new'
);

-- Who may run it ---------------------------------------------------------------------------------
select ok(
  not (select prosecdef from pg_catalog.pg_proc where oid = 'public.list_pool(text, text[])'::regprocedure)
  and pg_catalog.has_function_privilege('service_role', 'public.list_pool(text, text[])', 'EXECUTE')
  and not pg_catalog.has_function_privilege('anon', 'public.list_pool(text, text[])', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'public.list_pool(text, text[])', 'EXECUTE'),
  'it runs with the rights of the caller, and only the server may call it'
);

select * from finish();
rollback;
