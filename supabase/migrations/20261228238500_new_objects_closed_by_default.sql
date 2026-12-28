-- Safe today, open tomorrow: the DEFAULT privileges of the schema (set up by Supabase) gave the
-- public roles full rights on every table, sequence and function created later. Every migration
-- so far ends with its own "revoke"; one that forgets it would open its table to anyone holding
-- the public key of the project.
--
-- From here on a new table, sequence or function made by the role that runs the migrations starts
-- closed to anon and authenticated, and a new function is no longer callable by everyone.
-- (The per-schema lines take back what Supabase granted per schema. "Execute for everyone" on a
-- new function is a built-in default of the database, and only the line without a schema removes it.)

alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
alter default privileges revoke execute on functions from public;

-- The same for the other role that could create objects here (Supabase's own admin role). It is not
-- the role that runs migrations and owns nothing in this schema; changing its defaults needs
-- its own rights. Where this role lacks them, the step is skipped and says so.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_admin') and current_user <> 'supabase_admin' then
    begin
      alter default privileges for role supabase_admin in schema public revoke all on tables from anon, authenticated;
      alter default privileges for role supabase_admin in schema public revoke all on sequences from anon, authenticated;
      alter default privileges for role supabase_admin in schema public revoke all on functions from anon, authenticated;
    exception when insufficient_privilege then
      raise notice 'default privileges of supabase_admin in schema public were not changed: % may not change them', current_user;
    end;
  end if;
end $$;
