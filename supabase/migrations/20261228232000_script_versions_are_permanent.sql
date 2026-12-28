-- A script version is the text a call was made with. Until now nothing stopped a writer from
-- changing that text under the calls, or from deleting a version.
--
-- From here on, enforced by a trigger on script_version:
--   * a version is never deleted. One exception: the simulation reset (current_user is the reset
--     role) may delete a version that came from a suggestion and rests on simulated calls;
--   * a version approved by a person (it came from a suggestion, or its approver is anything but
--     the fixed name of the seed) never changes;
--   * a version that any call used, or that a later version is built on, never changes;
--   * what is left is exactly one case: the starting version, before its first use. Its wording
--     may still be corrected, through correct_starting_script below.
-- Additive: two functions, one trigger.

create function script_version_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if current_user = 'capzy_simulation_reset' and old.proposal_id is not null and old.based_on_simulated_calls then
      return old;
    end if;
    raise exception 'DELETE on script_version is not allowed: a script version is a permanent record';
  end if;

  if old.proposal_id is not null or old.approved_by <> 'starting version' then
    raise exception 'UPDATE on script_version is not allowed: version % was approved by a person and is permanent', old.version;
  end if;
  if exists (select 1 from sales_call c where c.script_version = old.version) then
    raise exception 'UPDATE on script_version is not allowed: calls were made with version %, it is permanent', old.version;
  end if;
  if exists (select 1 from script_version n where n.base_version = old.version) then
    raise exception 'UPDATE on script_version is not allowed: a later version is built on version %, it is permanent', old.version;
  end if;
  if new.version is distinct from old.version or new.line is distinct from old.line
     or new.approved_by is distinct from old.approved_by or new.approved_at is distinct from old.approved_at
     or new.proposal_id is distinct from old.proposal_id or new.base_version is distinct from old.base_version
     or new.based_on_simulated_calls is distinct from old.based_on_simulated_calls then
    raise exception 'UPDATE on script_version is not allowed: only the wording of an unused starting version can be corrected';
  end if;
  return new;
end $$;

create trigger script_version_permanent before update or delete on script_version
  for each row execute function script_version_guard();

-- "Correct the starting script in place before first use", as ONE step.
-- The row is locked first (for update). A call that is being opened with this version at the same
-- moment holds a key lock on the row, so one of the two waits for the other: either the call sees
-- the corrected text, or this function sees the call and changes nothing.
-- Returns true when the wording was corrected in place, false when the version is history already
-- (the caller then saves the corrected text as a new version).
create function correct_starting_script(p_version int, p_content jsonb, p_summary text) returns boolean
language plpgsql as $$
declare v script_version%rowtype;
begin
  select * into v from script_version where version = p_version for update;
  if not found then return false; end if;
  if v.proposal_id is not null or v.approved_by <> 'starting version' then return false; end if;
  if exists (select 1 from sales_call c where c.script_version = p_version) then return false; end if;
  if exists (select 1 from script_version n where n.base_version = p_version or (n.line = v.line and n.version > p_version)) then
    return false;
  end if;
  update script_version set content = p_content, change_summary = p_summary where version = p_version;
  return true;
end $$;

revoke execute on function script_version_guard(), correct_starting_script(int, jsonb, text) from anon, authenticated, public;
grant execute on function script_version_guard(), correct_starting_script(int, jsonb, text) to service_role;
