-- An open suggestion can only be written for the newest version of its script line.
--
-- What was wrong: the app reads "which version is the newest" and writes the suggestion in two
-- steps. An analysis that finished while a lead approved something could leave an open suggestion on
-- the version that had just been replaced. It could not be approved, but it stayed on the lead's
-- page as open, and nothing ever closed it.
--
-- Now a trigger on the table decides. It takes the same lock as approve_proposal and
-- start_script_version_from_code, so "is this still the newest version" is asked while no new
-- version can start, and it refuses the row with script_changed otherwise. The app treats that
-- answer as "nothing to suggest for the old version"; the doubt is counted under the new one.
create function script_proposal_for_latest_version() returns trigger language plpgsql as $$
declare
  v_line text;
  v_latest int;
begin
  if new.status <> 'open' then return new; end if;
  perform pg_advisory_xact_lock(hashtext('script_version'));
  select line into v_line from script_version where version = new.script_version;
  if not found then return new; end if;   -- the foreign key refuses it with its own message
  v_latest := latest_script_version(v_line);
  if v_latest <> new.script_version then
    raise exception 'script_changed' using hint = v_latest::text;
  end if;
  return new;
end $$;
create trigger script_proposal_for_latest_version before insert on script_proposal
  for each row execute function script_proposal_for_latest_version();
revoke all on function script_proposal_for_latest_version() from public, anon, authenticated;
