-- The starting script is put in place by a function, not by a direct write.
--
-- The app's role is about to lose the right to write script_version (next migration): a script
-- version is a record, made only by approving a suggestion, by a change of the script in the code,
-- or here, once, as version 1. This function can do exactly one thing: add version 1 of the real
-- line when the line has no version at all. It never changes anything that exists.
-- Returns true when it added the row.
create function seed_starting_script(p_content jsonb, p_summary text) returns boolean language plpgsql as $$
begin
  if p_content is null or jsonb_typeof(p_content) <> 'object' then raise exception 'content_required'; end if;
  perform pg_advisory_xact_lock(hashtext('script_version'));
  if exists (select 1 from script_version where line = 'main') then return false; end if;
  insert into script_version (version, line, content, change_summary, approved_by)
  values (1, 'main', p_content, p_summary, 'starting version');
  return true;
end $$;
revoke all on function seed_starting_script(jsonb, text) from public, anon, authenticated;
grant execute on function seed_starting_script(jsonb, text) to service_role;
