-- Access: server only. Catalog checks over the whole schema `public`, so a table or function added
-- later without its revoke fails here: every table has row-level security, nothing is granted to
-- anon or authenticated, and no function can be run by them. Then the same thing seen from the
-- outside: acting as each of the two roles, reading, writing and calling are refused.
-- Nothing is saved: the file ends with ROLLBACK.
begin;
select plan(25);

select has_table('public', 'firm', 'table firm exists');
select has_table('public', 'do_not_contact', 'table do_not_contact exists');
select has_table('public', 'sales_call', 'table sales_call exists');

select is_empty(
  $$
    select c.relname
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
  $$,
  'every table in public has RLS enabled'
);

select is_empty(
  $$select tablename, policyname from pg_catalog.pg_policies where schemaname = 'public'$$,
  'no policy exists in public: RLS with no policy lets nobody in but the server'
);

select is_empty(
  $$
    select c.relname, r.rolname, p.privilege
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    cross join (values ('anon'), ('authenticated')) as r (rolname)
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'),
                       ('TRIGGER')) as p (privilege)
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
      and pg_catalog.has_table_privilege(r.rolname, c.oid, p.privilege)
  $$,
  'no table or view in public grants anything to anon or authenticated'
);

select is_empty(
  $$
    select c.relname, a.attname, r.rolname
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    cross join (values ('anon'), ('authenticated')) as r (rolname)
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
      and pg_catalog.has_column_privilege(r.rolname, c.oid, a.attnum, 'SELECT, INSERT, UPDATE')
  $$,
  'no single column in public is granted to anon or authenticated'
);

select is_empty(
  $$
    select c.relname, r.rolname
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    cross join (values ('anon'), ('authenticated')) as r (rolname)
    where n.nspname = 'public' and c.relkind = 'S'
      and pg_catalog.has_sequence_privilege(r.rolname, c.oid, 'USAGE, SELECT, UPDATE')
  $$,
  'no sequence in public grants anything to anon or authenticated'
);

-- has_function_privilege also sees a grant to PUBLIC, which every new function gets by default.
select is_empty(
  $$
    select p.oid::regprocedure, r.rolname
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    cross join (values ('anon'), ('authenticated')) as r (rolname)
    where n.nspname = 'public'
      and pg_catalog.has_function_privilege(r.rolname, p.oid, 'EXECUTE')
  $$,
  'no function in public can be run by anon or authenticated'
);

select is_empty(
  $$
    select p.oid::regprocedure
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
  $$,
  'no security definer function in public can be run by anon'
);

select is_empty(
  $$
    select p.oid::regprocedure
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and not pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
  $$,
  'the server role can run every function in public'
);

-- What is created later starts closed ------------------------------------------------------------
create table public.zzpgtap_later_table (id int generated always as identity primary key);
create function public.zzpgtap_later_function() returns int language sql as 'select 1';
select ok(
  not pg_catalog.has_table_privilege('anon', 'public.zzpgtap_later_table', 'SELECT')
  and not pg_catalog.has_table_privilege('authenticated', 'public.zzpgtap_later_table', 'SELECT')
  and not pg_catalog.has_sequence_privilege('anon', 'public.zzpgtap_later_table_id_seq', 'USAGE'),
  'a table (and its sequence) created later is closed to anon and authenticated without any revoke'
);
select ok(
  not pg_catalog.has_function_privilege('anon', 'public.zzpgtap_later_function()', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'public.zzpgtap_later_function()', 'EXECUTE'),
  'a function created later cannot be run by anon or authenticated without any revoke'
);
select is_empty(
  $$
    select pg_catalog.pg_get_userbyid(d.defaclrole), d.defaclobjtype
    from pg_catalog.pg_default_acl d
    join pg_catalog.pg_namespace n on n.oid = d.defaclnamespace,
         pg_catalog.aclexplode(d.defaclacl) a
    where n.nspname = 'public'
      and d.defaclrole in (select c.relowner from pg_catalog.pg_class c where c.relnamespace = n.oid)
      and (a.grantee = 0 or pg_catalog.pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))
  $$,
  'no role that owns anything in public gives anon or authenticated a default right there'
);
drop function public.zzpgtap_later_function();
drop table public.zzpgtap_later_table;

-- The functions that run with their owner's rights ------------------------------------------------
select is(
  (select string_agg(n.nspname::text || '.' || p.proname::text, ', ' order by n.nspname::text, p.proname::text)
     from pg_catalog.pg_proc p
     join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     join pg_catalog.pg_roles r on r.oid = p.proowner
    where n.nspname in ('public', 'capzy_private') and p.prosecdef
      and not (r.rolname = 'capzy_simulation_reset' and n.nspname = 'capzy_private')
      and not (r.rolname = 'capzy_records' and n.nspname = 'public')),
  null,
  'a function that runs with its owner''s rights belongs to one of the two no-login roles: the reset (outside the served schema) or the record writer'
);
select is(
  (select string_agg(p.oid::regprocedure::text, ', ')
     from pg_catalog.pg_proc p
     join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     join pg_catalog.pg_roles r on r.oid = p.proowner
    where n.nspname in ('public', 'capzy_private') and p.prosecdef
      and (r.rolsuper or r.rolcanlogin
           or not coalesce((select bool_or(c like 'search_path=%') from unnest(p.proconfig) c), false)
           or pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
           or pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE'))),
  null,
  'every such function has a pinned search_path, an owner that cannot log in and is no superuser, and is closed to anon and authenticated'
);
select is(
  (select string_agg(t || ':' || p, ', ')
     from unnest(array['sales_call', 'status_change', 'firm_status', 'firm_profile_snapshot', 'do_not_contact', 'script_version',
                       'call_transcript', 'call_doubt', 'transcript_event', 'group_member', 'firm_group', 'simulation_run', 'suggestion_check']) t,
          unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
    where pg_catalog.has_table_privilege('service_role', 'public.' || t, p)),
  null,
  'the app''s role cannot insert, update, delete or empty any record table: they are written through functions only'
);
select is(
  (select string_agg(c.relname::text, ', ')
     from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and (pg_catalog.has_table_privilege('service_role', c.oid, 'TRIGGER')
           or pg_catalog.has_table_privilege('anon', c.oid, 'TRIGGER')
           or pg_catalog.has_table_privilege('authenticated', c.oid, 'TRIGGER'))),
  null,
  'no API role can attach a trigger to a table: a trigger would run with the record writer''s rights'
);
create table public.zzpgtap_trigger_default (id int);
select ok(
  not pg_catalog.has_table_privilege('service_role', 'public.zzpgtap_trigger_default', 'TRIGGER'),
  'a table made later starts without the trigger right for the app''s role'
);
drop table public.zzpgtap_trigger_default;
select ok(
  not (select rolcanlogin or rolsuper from pg_catalog.pg_roles where rolname = 'capzy_records')
  and not exists (select 1 from pg_catalog.pg_auth_members m join pg_catalog.pg_roles r on r.oid = m.roleid where r.rolname = 'capzy_records' and (m.set_option or m.inherit_option)),
  'the record writer is a role nobody can log in as and nobody can act as'
);
select ok(
  not pg_catalog.has_function_privilege('anon', 'capzy_private.reset_simulation(uuid)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('authenticated', 'capzy_private.reset_simulation(uuid)', 'EXECUTE')
  and not pg_catalog.has_schema_privilege('anon', 'capzy_private', 'USAGE')
  and not pg_catalog.has_schema_privilege('authenticated', 'capzy_private', 'USAGE'),
  'and anon and authenticated can neither reach nor run it'
);

-- From the outside ---------------------------------------------------------------------------
set local role anon;
select throws_ok(
  $$select count(*) from public.firm$$,
  '42501', null,
  'anon cannot read firm'
);
select throws_ok(
  $$insert into public.do_not_contact (company_number, set_by) values ('ZZPGTAP000', 'pgtap')$$,
  '42501', null,
  'anon cannot write do_not_contact'
);
select throws_ok(
  $$select public.is_do_not_contact('ZZPGTAP000', null, null)$$,
  '42501', null,
  'anon cannot run a function'
);
reset role;

set local role authenticated;
select throws_ok(
  $$select count(*) from public.sales_call$$,
  '42501', null,
  'authenticated cannot read sales_call'
);
reset role;

select * from finish();
rollback;
