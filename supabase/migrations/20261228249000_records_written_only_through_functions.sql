-- The record tables can only be written through the functions that keep their rules.
--
-- What was wrong: the guards looked at changes and deletes of rows that exist. A NEW row was not
-- checked at all. With the app's role one could write a finished, non-simulated call for a firm
-- nobody called, a history row with any text, a "joined" status with no call behind it, a script
-- version nobody approved, a sister company into a second list, and delete a whole list.
--
-- What decides now: WHO writes, as for the simulation reset.
--   * capzy_records   a role nobody can log in as and nobody is a member of. It may write the
--     record tables. It owns the functions listed below, and those run with its rights
--     (security definer) and a pinned search_path.
--   * the app's role (service_role) keeps SELECT on these tables and loses INSERT, UPDATE and DELETE.
--     It can still do everything the screens do, because every one of those writes already goes
--     through a function: start_call, record_result, set_recording, start_simulated_call,
--     create_group, receive_transcript, claim_transcripts, save_analysis, fail_analysis,
--     delete_expired_transcripts, approve_proposal, correct_starting_script,
--     start_script_version_from_code, seed_starting_script, claim_simulation_run,
--     release_simulation_run; plus two triggers that write a firm's status when the app saves or
--     changes a firm (firm_status_on_insert, firm_do_not_contact_on_key_change).
--   * the guards (triggers) stay as they are: they are the second line, and they also bind the owner.
--
-- Left with the app's role on purpose:
--   * script_proposal and script_proposal_call keep INSERT and UPDATE (not DELETE). The app works
--     out a suggestion in code (counting doubts, choosing the step, checking the wording) and writes
--     it in three statements. A suggestion is not a record of what happened; it changes nothing until
--     a lead approves it through approve_proposal, and the table's own trigger refuses one for a
--     version that is no longer in use.
--   * firm, fact, firm_office, firm_link, page_snapshot, pool_member, search_run, website_lookup,
--     login_failure: the search and the website reading write these directly; they are not call records.
--
-- About the converted functions (checked one by one):
--   * none builds SQL from text: every argument is used as a value, so there is nothing to inject;
--   * none asked "who is calling" through current_user or a session setting: the caller's name and
--     role arrive as arguments from the app, as before (the app is the only caller);
--   * search_path is pinned to public, pg_temp (temporary objects last, so they cannot stand in for
--     a table; the app's role cannot create anything in public). Names inside the bodies resolve
--     to public only.
--   * execute is taken from everyone and given to the app's role and to the role that runs the
--     migrations (the database tests call them as that role).
--
-- FOR LATER MIGRATIONS: a function listed here belongs to capzy_records. "create or replace" on
-- it needs the same three steps as at the end of this file (grant the role with set, change, revoke),
-- or drop the function and create it again, then run the loop below for it.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'capzy_records') then
    -- bypassrls: every table has row-level security with no policy.
    create role capzy_records nologin noinherit bypassrls;
  end if;
end $$;

grant usage on schema public to capzy_records;
grant select on all tables in schema public to capzy_records;
grant usage on all sequences in schema public to capzy_records;
grant execute on all functions in schema public to capzy_records;
alter default privileges in schema public grant select on tables to capzy_records;
alter default privileges in schema public grant execute on functions to capzy_records;
grant insert, update, delete on
  sales_call, status_change, firm_status, firm_profile_snapshot, do_not_contact, script_version,
  script_proposal, script_proposal_call, call_transcript, call_doubt, transcript_event,
  group_member, firm_group, simulation_run
  to capzy_records;

revoke insert, update, delete, truncate on
  sales_call, status_change, firm_status, firm_profile_snapshot, do_not_contact, script_version,
  call_transcript, call_doubt, transcript_event, group_member, firm_group, simulation_run
  from service_role, anon, authenticated;
revoke delete, truncate on script_proposal, script_proposal_call from service_role, anon, authenticated;

do $$
declare
  v_fn regprocedure;
  v_functions text[] := array[
    'public.start_call(uuid, text, integer, boolean, text, boolean)',
    'public.record_result(uuid, text, text, timestamptz, text, text, jsonb)',
    'public.set_recording(uuid, text, text)',
    'public.start_simulated_call(uuid, text, integer)',
    'public.create_group(text, integer, integer, text, text, jsonb)',
    'public.receive_transcript(text, uuid, text, timestamptz, jsonb, jsonb)',
    'public.claim_transcripts(integer, uuid, integer, integer)',
    'public.save_analysis(uuid, jsonb, integer, text)',
    'public.fail_analysis(uuid, text)',
    'public.delete_expired_transcripts()',
    'public.approve_proposal(uuid, text, text, jsonb, jsonb, boolean, text, jsonb)',
    'public.correct_starting_script(integer, jsonb, text)',
    'public.start_script_version_from_code(integer, jsonb, text)',
    'public.seed_starting_script(jsonb, text)',
    'public.claim_simulation_run(uuid, text, integer)',
    'public.release_simulation_run(uuid, text)',
    'public.firm_status_on_insert()',
    'public.firm_do_not_contact_on_key_change()'
  ];
  v_name text;
begin
  execute format('grant capzy_records to %I with set true, inherit false', current_user);
  grant create on schema public to capzy_records;
  foreach v_name in array v_functions loop
    v_fn := v_name::regprocedure;
    execute format('alter function %s security definer set search_path = public, pg_temp', v_fn);
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role, %I', v_fn, current_user);
    execute format('alter function %s owner to capzy_records', v_fn);
  end loop;
  revoke create on schema public from capzy_records;
  execute format('revoke capzy_records from %I granted by %I', current_user, current_user);
end $$;
