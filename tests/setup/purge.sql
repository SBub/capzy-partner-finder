-- Removes the made-up rows that the tests leave in the LOCAL database.
--
-- Why it exists: the database refuses to delete calls, history, profiles, do-not-contact records and
-- script versions, also for the app's own role. That is the guarantee, and the tests must not get
-- around it as the app. So the tests clean up here, as the DATABASE OWNER (role postgres, through
-- `docker exec`), which the app can never be: the app's role may not switch the triggers off
-- (tests/audit/n-database-access.test.ts checks that).
--
-- What counts as made-up, and nothing else:
--   a firm      whose company number starts with TEST, ZZAUDIT or ZZPGTAP, or which has no company
--               number and a name starting with "TEST ", "Zz Made-Up " or "Audit Test "
--   a script    version below zero (the tests build their own script lines there)
--   a city      whose key starts with "zz-test-place-" or "zzaudit-"
--   history left behind by a made-up firm that is already gone: the actor starts with TEST, ZZAUDIT or
--               ZZPGTAP (status history), the saved profile names a made-up firm (profile), the
--               company number or firm name carries the marker (do-not-contact list)
--   a transcript delivery whose id starts with "test-", or a simulator delivery for a call that is gone
--
-- Safety: one transaction. Before deleting, a fingerprint (row count and a hash of every row) is taken
-- of everything that is NOT made-up, table by table. After deleting, the same fingerprint is taken of
-- the WHOLE table. If any table differs, or a made-up firm turns out to be tied to a real city, list or
-- call, the transaction is rolled back and nothing changes.
\set ON_ERROR_STOP on
-- One snapshot for the whole purge: rows that other sessions write meanwhile are neither seen nor touched.
begin isolation level repeatable read;
set local lock_timeout = '10s';
-- Row triggers (the permanence guards) and foreign-key actions are off for this transaction only.
-- Every dependent row is therefore deleted by hand below.
set local session_replication_role = replica;

-- min_age_minutes (0 = everything): made-up firms, script versions and searches younger than this are
-- left for the next purge. The purge after a test run uses it, so that it never pulls rows from under
-- another test run that is going on at the same moment.
\if :{?min_age_minutes}
\else
  \set min_age_minutes 0
\endif
create temp table t_firm on commit drop as
  select id from public.firm
   where (company_number ~ '^(TEST|ZZAUDIT|ZZPGTAP)'
      or (company_number is null and name ~ '^(TEST |Zz Made-Up |Audit Test )'))
     and created_at <= now() - make_interval(mins => :min_age_minutes);
create temp table t_city on commit drop as
  select distinct city_key from (
    select city_key from public.search_run union all select city_key from public.firm_group union all select city_key from public.pool_member
  ) c where city_key ~ '^(zz-test-place-|zzaudit-)'
     -- only a made-up city that is finished with: no firm of it is being kept, no search of it is young
     and not exists (select 1 from public.pool_member m where m.city_key = c.city_key and m.firm_id not in (select id from t_firm))
     and not exists (select 1 from public.group_member m join public.firm_group g on g.id = m.group_id where g.city_key = c.city_key and m.firm_id not in (select id from t_firm))
     and not exists (select 1 from public.search_run r where r.city_key = c.city_key and r.started_at > now() - make_interval(mins => :min_age_minutes))
     and not exists (select 1 from public.firm_group g where g.city_key = c.city_key and g.created_at > now() - make_interval(mins => :min_age_minutes));
create temp table t_group on commit drop as
  select id from public.firm_group where city_key in (select city_key from t_city);
create temp table t_call on commit drop as
  select id from public.sales_call where firm_id in (select id from t_firm);
create temp table t_version on commit drop as
  select v.version from public.script_version v
   where v.version < 0
     -- a whole made-up script line at a time, and only when all of it is old enough and no kept call uses it
     and not exists (select 1 from public.script_version o where o.line = v.line and o.approved_at > now() - make_interval(mins => :min_age_minutes))
     and not exists (select 1 from public.sales_call c join public.script_version o on o.version = c.script_version where o.line = v.line and c.id not in (select id from t_call));
create temp table t_proposal on commit drop as
  select id from public.script_proposal where script_version in (select version from t_version);

-- Stop, and change nothing, if a made-up row is tied to anything real.
do $$
declare n int;
begin
  select count(*) into n from public.pool_member where firm_id in (select id from t_firm) and city_key !~ '^(zz-test-place-|zzaudit-)';
  if n > 0 then raise exception 'purge stopped: % made-up firm(s) are in the pool of a real city', n; end if;
  select count(*) into n from public.group_member m join public.firm_group g on g.id = m.group_id where m.firm_id in (select id from t_firm) and g.city_key !~ '^(zz-test-place-|zzaudit-)';
  if n > 0 then raise exception 'purge stopped: % made-up firm(s) are in a real list', n; end if;
  select count(*) into n from public.group_member where group_id in (select id from t_group) and firm_id not in (select id from t_firm);
  if n > 0 then raise exception 'purge stopped: % real firm(s) are in a made-up list', n; end if;
  select count(*) into n from public.pool_member where city_key in (select city_key from t_city) and firm_id not in (select id from t_firm);
  if n > 0 then raise exception 'purge stopped: % real firm(s) are in the pool of a made-up city', n; end if;
  select count(*) into n from public.sales_call where script_version in (select version from t_version) and id not in (select id from t_call);
  if n > 0 then raise exception 'purge stopped: % call(s) of a real firm use a made-up script version', n; end if;
  select count(*) into n from public.script_version where version not in (select version from t_version) and (base_version in (select version from t_version) or proposal_id in (select id from t_proposal));
  if n > 0 then raise exception 'purge stopped: % real script version(s) are built on a made-up one', n; end if;
  select count(*) into n from public.firm_link where (firm_a in (select id from t_firm)) <> (firm_b in (select id from t_firm));
  if n > 0 then raise exception 'purge stopped: % link(s) join a made-up firm and a real one', n; end if;
end $$;

-- One row per table: what is made-up. Everything else must still be there afterwards, unchanged.
create temp table t_rule (tbl text primary key, made_up text not null) on commit drop;
insert into t_rule values
  ('script_proposal_call',  'proposal_id in (select id from t_proposal) or call_id in (select id from t_call)'),
  ('call_doubt',            'call_id in (select id from t_call) or script_version in (select version from t_version)'),
  ('call_transcript',       'call_id in (select id from t_call)'),
  ('transcript_event',      $r$call_id in (select id from t_call) or ((event_id like 'test-%' or (event_id like 'sim-%' and (call_id is null or call_id not in (select id from public.sales_call)))) and event_id not in (select t.event_id from public.call_transcript t where t.call_id not in (select id from t_call)))$r$),
  ('script_proposal',       'id in (select id from t_proposal)'),
  ('sales_call',            'id in (select id from t_call)'),
  ('suggestion_check',      'script_version in (select version from t_version)'),
  ('script_version',        'version in (select version from t_version)'),
  ('status_change',         $r$firm_id in (select id from t_firm) or (firm_id not in (select id from public.firm) and actor ~ '^(TEST|ZZAUDIT|ZZPGTAP)')$r$),
  ('firm_profile_snapshot', $r$firm_id in (select id from t_firm) or (firm_id not in (select id from public.firm) and (coalesce(snapshot #>> '{firm,company_number}', '') ~ '^(TEST|ZZAUDIT|ZZPGTAP)' or coalesce(snapshot #>> '{firm,name}', '') ~ '^(TEST |Zz Made-Up |Audit Test )'))$r$),
  ('do_not_contact',        $r$coalesce(company_number, '') ~ '^(TEST|ZZAUDIT|ZZPGTAP)' or (company_number is null and coalesce(firm_name, '') ~ '^(TEST|Zz Made-Up |Audit Test )')$r$),
  ('fact',                  'firm_id in (select id from t_firm)'),
  ('page_snapshot',         'firm_id in (select id from t_firm)'),
  ('firm_office',           'firm_id in (select id from t_firm)'),
  ('firm_link',             'firm_a in (select id from t_firm) or firm_b in (select id from t_firm)'),
  ('website_lookup',        'firm_id in (select id from t_firm)'),
  ('firm_status',           'firm_id in (select id from t_firm)'),
  ('group_member',          'group_id in (select id from t_group) or (firm_id in (select id from t_firm) and group_id in (select g.id from public.firm_group g where g.city_key ~ ''^(zz-test-place-|zzaudit-)''))'),
  ('pool_member',           'city_key in (select city_key from t_city) or (firm_id in (select id from t_firm) and city_key ~ ''^(zz-test-place-|zzaudit-)'')'),
  -- The lease of a list simulation: with its test list, and any left without a list (the purge
  -- runs with the foreign-key cascades off).
  ('simulation_run',        'group_id in (select id from t_group) or group_id not in (select id from public.firm_group)'),
  ('firm_group',            'id in (select id from t_group)'),
  ('search_run',            'city_key in (select city_key from t_city)'),
  ('firm',                  'id in (select id from t_firm)');

create temp table t_print (tbl text primary key, rows_before bigint, kept_rows bigint, kept_hash text, removed bigint, rows_after bigint, hash_after text) on commit drop;

do $$
declare r record; n bigint; h text; d bigint;
begin
  -- Tables the purge never touches are fingerprinted whole, to show that too.
  for r in
    select c.relname::text as tbl, coalesce(t.made_up, 'false') as made_up, t.tbl is not null as purged
      from pg_class c join pg_namespace s on s.oid = c.relnamespace left join t_rule t on t.tbl = c.relname
     where s.nspname = 'public' and c.relkind = 'r' and c.relname <> 'login_failure'
  loop
    execute format('select count(*), coalesce(md5(string_agg(md5(x::text), '''' order by md5(x::text))), ''empty'') from public.%I x where not coalesce((%s), false)', r.tbl, r.made_up) into n, h;
    insert into t_print (tbl, kept_rows, kept_hash) values (r.tbl, n, h);
    execute format('select count(*) from public.%I', r.tbl) into n;
    update t_print set rows_before = n where tbl = r.tbl;
  end loop;
  -- Children first.
  for r in
    select t.tbl, t.made_up from t_rule t
     order by array_position(array['script_proposal_call','call_doubt','call_transcript','transcript_event','script_proposal','sales_call','suggestion_check','script_version',
       'status_change','firm_profile_snapshot','do_not_contact','fact','page_snapshot','firm_office','firm_link','website_lookup','firm_status',
       'simulation_run','group_member','pool_member','firm_group','search_run','firm'], t.tbl)
  loop
    execute format('delete from public.%I where %s', r.tbl, r.made_up);
    get diagnostics d = row_count;
    update t_print set removed = d where tbl = r.tbl;
  end loop;
  for r in select tbl from t_print loop
    execute format('select count(*), coalesce(md5(string_agg(md5(x::text), '''' order by md5(x::text))), ''empty'') from public.%I x', r.tbl) into n, h;
    update t_print set rows_after = n, hash_after = h where tbl = r.tbl;
  end loop;
  select count(*) into n from t_print where rows_after <> kept_rows or hash_after <> kept_hash;
  if n > 0 then
    raise exception 'purge stopped and rolled back: % table(s) would not be left exactly as their real rows were: %', n,
      (select string_agg(tbl, ', ') from t_print where rows_after <> kept_rows or hash_after <> kept_hash);
  end if;
  -- Nothing may be left pointing at a row that is gone (foreign keys were off).
  select count(*) into n from public.sales_call c where not exists (select 1 from public.firm f where f.id = c.firm_id)
     or not exists (select 1 from public.script_version v where v.version = c.script_version);
  if n > 0 then raise exception 'purge stopped and rolled back: % call(s) would be left without a firm or a script version', n; end if;
  select count(*) into n from public.script_version v where v.proposal_id is not null and not exists (select 1 from public.script_proposal p where p.id = v.proposal_id);
  if n > 0 then raise exception 'purge stopped and rolled back: % script version(s) would be left without their suggestion', n; end if;
  select count(*) into n from public.call_transcript t where not exists (select 1 from public.transcript_event e where e.event_id = t.event_id);
  if n > 0 then raise exception 'purge stopped and rolled back: % transcript(s) would be left without their delivery', n; end if;
end $$;

select 'PURGE ' || rpad(tbl, 22) || ' before ' || lpad(rows_before::text, 6) || '  removed ' || lpad(coalesce(removed, 0)::text, 6)
       || '  left ' || lpad(rows_after::text, 6) || '  real rows unchanged: ' || (rows_after = kept_rows and hash_after = kept_hash)
  from t_print order by coalesce(removed, 0) desc, tbl;
select 'PURGE TOTAL removed ' || coalesce(sum(removed), 0) from t_print;
commit;
