-- A new script version, for whatever reason, closes the open suggestions of the older versions.
--
-- Before: only approve_proposal closed them. A version that started another way (the starting script
-- changed in the code after calls had used it) left the open suggestions pointing at a script nobody
-- used any more, and the Script page went on showing them.
--
-- Now a trigger does it in the same transaction as the new version, so the two cannot be seen apart.
-- Nothing is lost: a doubt belongs to the call it was raised in, and so to that call's script version.
-- Under the new version the count starts at zero, and the doubt is suggested again if it keeps coming up.

create function script_version_closes_open_suggestions() returns trigger language plpgsql as $$
begin
  -- A version made by approving a suggestion: approve_proposal closes the others itself, with its own wording.
  if new.proposal_id is not null then return new; end if;
  update script_proposal p
     set status = 'superseded', decided_at = now(), updated_at = now(),
         decision_reason = format('Version %s replaced the script this suggestion was made for. The doubt is counted afresh under the new version and is suggested again if it keeps coming up.', new.version)
   where p.status = 'open'
     and p.script_version in (select v.version from script_version v where v.line = new.line and v.version < new.version);
  return new;
end $$;
create trigger script_version_closes_open_suggestions after insert on script_version
  for each row execute function script_version_closes_open_suggestions();

-- The script text lives in the code. When it changes there after calls have used the stored version,
-- the stored version is history and the new text becomes a new version. That is a change nobody
-- approved on a screen, so it is recorded as what it is: approved_by = 'code change'.
-- One step: the lock is the one approve_proposal takes, so the two cannot both make "the next version".
-- Returns the number of the version that now holds this text.
create function start_script_version_from_code(p_base int, p_content jsonb, p_summary text) returns int
language plpgsql as $$
declare
  v_latest int;
  v_new int;
begin
  if p_content is null or jsonb_typeof(p_content) <> 'object' then raise exception 'content_required'; end if;
  perform pg_advisory_xact_lock(hashtext('script_version'));
  v_latest := latest_script_version('main');
  if v_latest is null then raise exception 'no_script_version'; end if;
  -- Someone was faster (another server instance, or a lead approved a suggestion): nothing to add.
  if v_latest <> p_base then return v_latest; end if;
  v_new := v_latest + 1;
  insert into script_version (version, line, content, change_summary, base_version, approved_by)
  values (v_new, 'main', p_content, p_summary, v_latest, 'code change');
  return v_new;
end $$;
revoke all on function start_script_version_from_code(int, jsonb, text) from public, anon, authenticated;
grant execute on function start_script_version_from_code(int, jsonb, text) to service_role;
revoke all on function script_version_closes_open_suggestions() from public, anon, authenticated;

-- Rows that are already in this state: an open suggestion for a version that is no longer the latest of its line.
update script_proposal p
   set status = 'superseded', decided_at = now(), updated_at = now(),
       decision_reason = format('Version %s replaced the script this suggestion was made for. The doubt is counted afresh under the new version and is suggested again if it keeps coming up.',
                                (select max(v2.version) from script_version v2 where v2.line = v.line))
  from script_version v
 where v.version = p.script_version and p.status = 'open'
   and exists (select 1 from script_version n where n.line = v.line and n.version > v.version);
