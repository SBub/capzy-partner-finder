-- The app's role cannot attach a trigger to any table.
--
-- Found while checking the previous migration: Supabase gives the app's role the TRIGGER right on
-- every table. With it, a session of that role could write a function in its own temporary schema
-- and attach it as a trigger to a record table. The next time a record function (start_call, ...)
-- wrote that table, the trigger ran with the record writer's rights and could write any record.
-- The app never creates a trigger, so the right is taken away, on every table and for tables made
-- later. REFERENCES goes with it: the app never creates a table that points at ours.
revoke trigger, references on all tables in schema public from service_role, anon, authenticated;
alter default privileges in schema public revoke trigger, references on tables from service_role, anon, authenticated;
-- The same for tables Supabase's own admin role might create here later. Where the role that runs
-- the migrations may not change those defaults, the step is skipped and says so (as in
-- "new objects closed by default").
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_admin') and current_user <> 'supabase_admin' then
    begin
      alter default privileges for role supabase_admin in schema public revoke trigger, references on tables from service_role, anon, authenticated;
    exception when insufficient_privilege then
      raise notice 'default privileges of supabase_admin in schema public were not changed: % may not change them', current_user;
    end;
  end if;
end $$;
