-- Learning from calls: transcript by webhook, analysis, proposal for the sales lead, script version 2,
-- "simulate the list" and its reset.
--
-- Additive only: new tables, new columns, new functions, and new bodies for record_result and for
-- three guards (same names, stricter or equal in every normal path).
--
-- What must never go wrong here, and where it is enforced:
--   * the same transcript sent twice is processed once         transcript_event.event_id is the primary key
--   * no transcript without agreed recording                    receive_transcript refuses and stores why
--   * one transcript per call, the first one wins               call_transcript.call_id is the primary key
--   * a script change needs a sales lead, and happens once      approve_proposal (lock + status check)
--   * a version is never edited                                 approve_proposal only inserts
--   * a simulated "do not contact" never becomes permanent      record_result writes no tombstone for it
--   * reset never touches a real call or a tombstone            reset_simulation + the guards below

-- ---------------------------------------------------------------------------
-- SCRIPT VERSIONS: who, when, what and why were already there. Added: the proposal, the change, the line.
-- ---------------------------------------------------------------------------

-- "line": the script the sales team uses is the line 'main' (versions 1, 2, 3...). Tests and demo
-- spaces keep their own line with numbers below zero, so nothing they approve can ever become the
-- team's script: the app reads "the newest version" as the highest number, and those are positive.
alter table script_version add column line text not null default 'main';
alter table script_version add constraint script_version_line_sign check ((line = 'main') = (version > 0));
alter table script_version add column proposal_id uuid;
alter table script_version add column change jsonb;                -- { doubt_type, action, step_id, added_lines, step_before, step_after }
alter table script_version add column based_on_simulated_calls boolean not null default false;

create function latest_script_version(p_line text default 'main') returns int language sql stable as $$
  select max(version) from script_version where line = p_line;
$$;

-- ---------------------------------------------------------------------------
-- CALLS: one mark for calls that "Simulate the list" started by itself.
-- ---------------------------------------------------------------------------
alter table sales_call add column auto_run boolean not null default false;

-- ---------------------------------------------------------------------------
-- TRANSCRIPTS
-- ---------------------------------------------------------------------------

-- Every webhook event we ever accepted the signature of, stored once, with what we did with it.
-- No link to sales_call on purpose: an event for an unknown call is stored too.
create table transcript_event (
  event_id text primary key,
  call_id uuid,
  source text not null,
  occurred_at timestamptz,
  received_at timestamptz not null default now(),
  outcome text not null check (outcome in ('stored', 'rejected')),
  reject_reason text,   -- invalid_body | unknown_call | recording_refused | call_not_recorded
                        -- | simulated_transcript_for_real_call | call_already_has_transcript
  check ((outcome = 'rejected') = (reject_reason is not null))
);
create index transcript_event_call_idx on transcript_event (call_id);

-- The transcript of a call. One per call: the first event wins, a later one with another id is rejected.
-- The words are deleted 90 days after the call (delete_expired_transcripts); the row and the analysis stay.
create table call_transcript (
  call_id uuid primary key references sales_call (id) on delete cascade,
  event_id text not null unique references transcript_event (event_id),
  source text not null,
  is_simulated boolean not null,
  meta jsonb not null default '{}'::jsonb,   -- simulator only: { persona, written: model | template | mixed, implied_result }
  lines jsonb,                               -- [{ speaker, text, step? }]; null once deleted
  line_count int not null,
  occurred_at timestamptz,
  received_at timestamptz not null default now(),
  delete_after timestamptz not null,
  text_deleted_at timestamptz,
  -- received: waiting for analysis.  analysed: done.  failed: the analysis did not work; it can be run again.
  status text not null default 'received' check (status in ('received', 'analysed', 'failed')),
  status_reason text,
  attempts int not null default 0,
  claimed_until timestamptz,                 -- a worker holds it until then; a dead worker lets go by itself
  analysed_at timestamptz,
  model text,
  doubts_kept int,
  doubts_rejected int,                       -- quotes the model gave that are not in the transcript
  check ((lines is null) = (text_deleted_at is not null))
);
create index call_transcript_pending_idx on call_transcript (received_at) where status <> 'analysed';

-- One doubt the accountant raised, proven by an exact quote from the transcript.
create table call_doubt (
  id uuid primary key default gen_random_uuid(),
  call_id uuid not null references call_transcript (call_id) on delete cascade,
  script_version int not null references script_version (version),
  is_simulated boolean not null,
  doubt_type text not null,
  quote text,                                -- null once the transcript text was deleted
  line_index int not null,
  after_step text,                           -- id of the script step it followed, when known
  answered boolean not null,                 -- did the salesperson's script answer it in this call
  created_at timestamptz not null default now()
);
create index call_doubt_version_idx on call_doubt (script_version, doubt_type);

-- The webhook, as one step: remember the event, decide, store. Returns what was done.
--   { status: 'stored' }
--   { status: 'duplicate', first_outcome, reason }   same event id again: nothing is done
--   { status: 'rejected', reason }                   stored with its reason
create function receive_transcript(
  p_event_id text, p_call_id uuid, p_source text, p_occurred_at timestamptz, p_lines jsonb, p_meta jsonb default '{}'::jsonb
) returns jsonb language plpgsql as $$
declare
  v_call sales_call%rowtype;
  v_prev transcript_event%rowtype;
  v_reason text;
begin
  -- Two deliveries of one event at the same moment: the second waits here and then finds the first.
  insert into transcript_event (event_id, call_id, source, occurred_at, outcome)
  values (p_event_id, p_call_id, p_source, p_occurred_at, 'stored')
  on conflict (event_id) do nothing;
  if not found then
    select * into v_prev from transcript_event where event_id = p_event_id;
    return jsonb_build_object('status', 'duplicate', 'first_outcome', v_prev.outcome, 'reason', v_prev.reject_reason);
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    v_reason := 'invalid_body';
  else
    select * into v_call from sales_call where id = p_call_id for update;
    if not found then
      v_reason := 'unknown_call';
    elsif v_call.recording <> 'agreed' then
      v_reason := 'recording_refused';
    elsif v_call.result = 'not_recorded' then
      v_reason := 'call_not_recorded';
    elsif p_source = 'simulator' and not v_call.is_simulated then
      -- Made-up words are never attached to a real call.
      v_reason := 'simulated_transcript_for_real_call';
    elsif exists (select 1 from call_transcript t where t.call_id = p_call_id) then
      v_reason := 'call_already_has_transcript';
    end if;
  end if;

  if v_reason is not null then
    update transcript_event set outcome = 'rejected', reject_reason = v_reason where event_id = p_event_id;
    return jsonb_build_object('status', 'rejected', 'reason', v_reason);
  end if;

  -- A transcript may arrive after the result was saved: that is fine, the call is known.
  insert into call_transcript (call_id, event_id, source, is_simulated, meta, lines, line_count, occurred_at, delete_after)
  values (p_call_id, p_event_id, p_source, v_call.is_simulated, coalesce(p_meta, '{}'::jsonb), p_lines,
          jsonb_array_length(p_lines), p_occurred_at, v_call.started_at + interval '90 days');
  return jsonb_build_object('status', 'stored');
end $$;

-- Deletes the words of transcripts older than 90 days. The row, the status, the doubt types and the
-- counts stay; the quotes go, because a quote is a piece of the transcript.
create function delete_expired_transcripts() returns int language plpgsql as $$
declare v_count int;
begin
  with gone as (
    update call_transcript set lines = null, text_deleted_at = now()
     where lines is not null and delete_after <= now()
    returning call_id
  ), quotes as (
    update call_doubt d set quote = null from gone g where d.call_id = g.call_id
    returning d.id
  )
  select (select count(*) from gone) into v_count;
  -- A transcript that was never analysed and is now gone cannot be analysed any more.
  update call_transcript set status = 'failed', status_reason = 'The transcript was deleted after 90 days before it was analysed.'
   where lines is null and status = 'received';
  return v_count;
end $$;

-- Hands out transcripts that wait for analysis, each to one worker only.
-- A failed one is tried again until p_max_attempts; asking for one call by id tries it regardless.
create function claim_transcripts(
  p_limit int default 2, p_call_id uuid default null, p_lease_seconds int default 150, p_max_attempts int default 3
) returns setof call_transcript language sql as $$
  update call_transcript t
     set claimed_until = now() + make_interval(secs => p_lease_seconds), attempts = t.attempts + 1
   where t.call_id in (
     select c.call_id from call_transcript c
      where c.lines is not null
        and (c.claimed_until is null or c.claimed_until < now())
        and (c.status = 'received' or (c.status = 'failed' and (p_call_id is not null or c.attempts < p_max_attempts)))
        and (p_call_id is null or c.call_id = p_call_id)
      order by c.received_at
      limit p_limit
      for update skip locked)
  returning t.*;
$$;

-- Saves an analysis in one step. Saving twice changes nothing: the first one stays.
-- p_doubts: [{ doubt_type, quote, line_index, after_step, answered }]
create function save_analysis(p_call_id uuid, p_doubts jsonb, p_rejected int, p_model text) returns boolean language plpgsql as $$
declare v_call sales_call%rowtype;
begin
  update call_transcript
     set status = 'analysed', status_reason = null, claimed_until = null, analysed_at = now(), model = p_model,
         doubts_kept = jsonb_array_length(p_doubts), doubts_rejected = p_rejected
   where call_id = p_call_id and status <> 'analysed';
  if not found then return false; end if;
  select * into v_call from sales_call where id = p_call_id;
  delete from call_doubt where call_id = p_call_id;
  insert into call_doubt (call_id, script_version, is_simulated, doubt_type, quote, line_index, after_step, answered)
  select p_call_id, v_call.script_version, v_call.is_simulated, d->>'doubt_type', d->>'quote',
         (d->>'line_index')::int, nullif(d->>'after_step', ''), (d->>'answered')::boolean
    from jsonb_array_elements(p_doubts) d;
  return true;
end $$;

create function fail_analysis(p_call_id uuid, p_reason text) returns void language sql as $$
  update call_transcript set status = 'failed', status_reason = p_reason, claimed_until = null
   where call_id = p_call_id and status <> 'analysed';
$$;

-- ---------------------------------------------------------------------------
-- PROPOSALS: a suggestion for the sales lead. Nothing changes until a sales lead approves.
-- ---------------------------------------------------------------------------
create table script_proposal (
  id uuid primary key default gen_random_uuid(),
  script_version int not null references script_version (version),
  doubt_type text not null,
  status text not null default 'open' check (status in ('open', 'approved', 'rejected', 'superseded')),
  step_id text not null,                     -- add_line: the step that gets the line. add_step: the step it comes after.
  action text not null check (action in ('add_line', 'add_step')),
  proposed_lines jsonb not null,             -- string[]; empty when only Capzy can give the answer
  wording_source text not null check (wording_source in ('model', 'approved_answer', 'needs_capzy')),
  wording_note text,                         -- why the model's wording was not used, when it was not
  reason text not null,
  calls_raised int not null,                 -- calls of this version where the doubt was raised and not answered
  calls_analysed int not null,               -- analysed calls of this version
  simulated_calls_raised int not null,
  simulated_calls_analysed int not null,
  threshold int not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  final_lines jsonb,
  edited boolean,
  result_version int,
  -- One proposal per script version and doubt, ever: a rejected one is not raised again for that version.
  unique (script_version, doubt_type)
);
alter table script_version add constraint script_version_proposal_fk foreign key (proposal_id) references script_proposal (id);

-- The calls that support a proposal, each through one verified doubt.
create table script_proposal_call (
  proposal_id uuid not null references script_proposal (id) on delete cascade,
  doubt_id uuid not null references call_doubt (id) on delete cascade,
  call_id uuid not null,
  primary key (proposal_id, doubt_id)
);
create index script_proposal_call_call_idx on script_proposal_call (call_id);

-- Approve: the next version is a NEW row; the old one is not touched. Sales lead only.
-- Two leads pressing at once: the lock makes them wait in turn, the second finds the proposal
-- approved and gets the same version back with created = false.
-- Errors: sales_lead_only, proposal_not_found, proposal_closed (hint: its status),
--         script_changed (another version was approved since the proposal was made), text_required.
create function approve_proposal(
  p_id uuid, p_actor text, p_role text, p_content jsonb, p_final_lines jsonb, p_edited boolean, p_summary text, p_change jsonb
) returns jsonb language plpgsql as $$
declare
  v_p script_proposal%rowtype;
  v_line text;
  v_latest int;
  v_new int;
begin
  if p_role is distinct from 'sales_lead' then raise exception 'sales_lead_only'; end if;
  if coalesce(trim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  perform pg_advisory_xact_lock(hashtext('script_version'));
  select * into v_p from script_proposal where id = p_id for update;
  if not found then raise exception 'proposal_not_found'; end if;
  if v_p.status = 'approved' then
    return jsonb_build_object('version', v_p.result_version, 'created', false, 'approved_by', v_p.decided_by);
  end if;
  if v_p.status <> 'open' then raise exception 'proposal_closed' using hint = v_p.status; end if;
  select line into v_line from script_version where version = v_p.script_version;
  v_latest := latest_script_version(v_line);
  if v_latest <> v_p.script_version then raise exception 'script_changed' using hint = v_latest::text; end if;
  if p_final_lines is null or jsonb_typeof(p_final_lines) <> 'array' or jsonb_array_length(p_final_lines) = 0 then
    raise exception 'text_required';
  end if;

  v_new := v_latest + 1;
  insert into script_version (version, line, content, change_summary, change_reason, base_version, approved_by, proposal_id, change, based_on_simulated_calls)
  values (v_new, v_line, p_content, p_summary, v_p.reason, v_latest, p_actor, p_id, p_change, v_p.simulated_calls_raised > 0);
  update script_proposal
     set status = 'approved', decided_by = p_actor, decided_at = now(), final_lines = p_final_lines,
         edited = coalesce(p_edited, false), result_version = v_new, updated_at = now()
   where id = p_id;
  -- One change per version, so we can tell what helped. The other open suggestions close;
  -- if the doubt keeps coming up under the new version, it is suggested again.
  update script_proposal
     set status = 'superseded', decided_at = now(), updated_at = now(),
         decision_reason = format('Version %s was approved first. One change per version; this doubt is suggested again if it keeps coming up.', v_new)
   where script_version = v_p.script_version and status = 'open';
  return jsonb_build_object('version', v_new, 'created', true, 'approved_by', p_actor);
end $$;

-- Reject: sales lead only, once. Errors as above.
create function reject_proposal(p_id uuid, p_actor text, p_role text, p_reason text) returns jsonb language plpgsql as $$
declare v_p script_proposal%rowtype;
begin
  if p_role is distinct from 'sales_lead' then raise exception 'sales_lead_only'; end if;
  if coalesce(trim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'reason_required'; end if;
  select * into v_p from script_proposal where id = p_id for update;
  if not found then raise exception 'proposal_not_found'; end if;
  if v_p.status = 'rejected' then return jsonb_build_object('rejected', false, 'rejected_by', v_p.decided_by); end if;
  if v_p.status <> 'open' then raise exception 'proposal_closed' using hint = v_p.status; end if;
  update script_proposal
     set status = 'rejected', decided_by = p_actor, decided_at = now(), decision_reason = p_reason, updated_at = now()
   where id = p_id;
  return jsonb_build_object('rejected', true, 'rejected_by', p_actor);
end $$;

-- ---------------------------------------------------------------------------
-- A SIMULATED "DO NOT CONTACT" IS NOT PERMANENT
-- ---------------------------------------------------------------------------
-- Until now every "do not contact" result wrote a row in do_not_contact, which can never be deleted.
-- In a simulated call nobody was spoken to, so nobody asked us to stop: a permanent record would be
-- an invented fact about a real firm. From here on a simulated call sets the firm's status to
-- "do not contact" (so the list and the call rules behave exactly as for a real one) but writes
-- NO tombstone. reset_simulation can therefore put the firm back. A real call is unchanged.
-- The body below is the one from 20261228200000 with that one condition added.
create or replace function record_result(
  p_call_id uuid, p_actor text, p_result text,
  p_callback_at timestamptz default null, p_main_doubt text default null,
  p_not_interested_reason text default null, p_notes jsonb default null
) returns void language plpgsql as $$
declare
  v_call sales_call%rowtype;
  v_firm firm%rowtype;
  v_from text;
  v_firm_id uuid;
begin
  -- Lock order is always practice first, then rows: the same order as start_call.
  select firm_id into v_firm_id from sales_call where id = p_call_id;
  if not found then raise exception 'call_not_found'; end if;
  perform pg_advisory_xact_lock(hashtext('practice:' || practice_key_of(v_firm_id)));

  select * into v_call from sales_call where id = p_call_id for update;
  if not found then raise exception 'call_not_found'; end if;
  if v_call.ended_at is not null then raise exception 'result_already_saved'; end if;
  if v_call.actor <> p_actor then raise exception 'not_your_call'; end if;
  if p_result = 'call_back' and p_callback_at is null then raise exception 'callback_date_required'; end if;

  update sales_call
     set ended_at = now(), result = p_result, main_doubt = p_main_doubt,
         not_interested_reason = p_not_interested_reason, notes = p_notes
   where id = p_call_id;

  select status into v_from from firm_status where firm_id = v_call.firm_id for update;
  update firm_status
     set status = p_result,
         reserved_by = null, reserved_until = null,
         callback_at = case when p_result = 'call_back' then p_callback_at end,
         callback_owner = case when p_result = 'call_back' then p_actor end,
         notes_missing = (v_call.recording = 'refused' and p_notes is null and p_main_doubt is null
                          and p_result not in ('no_answer'))
   where firm_id = v_call.firm_id;

  insert into status_change (firm_id, from_status, to_status, event, actor, call_id)
  values (v_call.firm_id, v_from, p_result, 'result_saved', p_actor, p_call_id);

  if p_result = 'do_not_contact' and not v_call.is_simulated then
    select * into v_firm from firm where id = v_call.firm_id;
    insert into do_not_contact (company_number, google_place_id, website_domain, firm_name, set_by)
    values (v_firm.company_number, v_firm.google_place_id, v_firm.website_domain, v_firm.name, p_actor);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- GUARDS, with one narrow door for reset_simulation
-- ---------------------------------------------------------------------------
-- The door is a setting that lives only inside the transaction of reset_simulation. Even with it:
--   * a status change can be deleted only when it belongs to a simulated call;
--   * a profile snapshot only when the firm has no real call;
--   * "do not contact" can be left only when no tombstone exists for the firm.
-- do_not_contact itself keeps its old guard: no door at all.

create function status_change_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_setting('capzy.simulation_reset', true) = 'on'
     and exists (select 1 from sales_call c where c.id = old.call_id and c.is_simulated) then
    return old;
  end if;
  raise exception '% on % is not allowed: this record is permanent', tg_op, tg_table_name;
end $$;
drop trigger status_change_permanent on status_change;
create trigger status_change_permanent before update or delete on status_change
  for each row execute function status_change_guard();

create function firm_profile_snapshot_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_setting('capzy.simulation_reset', true) = 'on'
     and not exists (select 1 from sales_call c where c.firm_id = old.firm_id and not c.is_simulated) then
    return old;
  end if;
  raise exception '% on % is not allowed: this record is permanent', tg_op, tg_table_name;
end $$;
drop trigger firm_profile_snapshot_permanent on firm_profile_snapshot;
create trigger firm_profile_snapshot_permanent before update or delete on firm_profile_snapshot
  for each row execute function firm_profile_snapshot_guard();

create or replace function firm_status_guard() returns trigger language plpgsql as $$
begin
  if old.status = 'do_not_contact' and new.status <> 'do_not_contact' then
    if not (current_setting('capzy.simulation_reset', true) = 'on'
            and not exists (select 1 from firm f where f.id = old.firm_id
                             and is_do_not_contact(f.company_number, f.google_place_id, f.website_domain))) then
      raise exception 'do_not_contact is permanent';
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- SIMULATE THE LIST
-- ---------------------------------------------------------------------------

-- Starts one simulated call through the normal start_call, so every rule applies (practice lock,
-- do not contact, do not call, same day). Only for a practice that has no call at all yet:
-- pressing twice never opens a second call. number_checked is false: nobody checked a number,
-- because nobody is phoned.
create function start_simulated_call(p_firm_id uuid, p_actor text, p_script_version int) returns uuid language plpgsql as $$
declare v_call_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('practice:' || practice_key_of(p_firm_id)));
  if exists (select 1 from sales_call c where c.firm_id in (select practice_firms(p_firm_id))) then
    raise exception 'already_called';
  end if;
  v_call_id := start_call(p_firm_id, p_actor, p_script_version, false, 'agreed', true);
  update sales_call set auto_run = true where id = v_call_id;
  return v_call_id;
end $$;

-- Removes what simulation left on the firms of one list, so the demo can be shown again:
-- simulated calls, their transcripts, doubts and webhook events, the status history of those calls,
-- suggestions that rest only on those calls, and script versions approved from such suggestions.
-- Firm statuses go back to what the remaining history says ('new' when there is none).
--
-- What it cannot do, by construction:
--   * touch a call that is not simulated (every statement filters on is_simulated, and the guards check again);
--   * touch do_not_contact (its guard has no door);
--   * delete a script version that any remaining call or later version still uses: that version
--     and its suggestion are kept and reported in "kept_versions";
--   * delete a version that did not come from a suggestion (version 1 has no proposal).
create function reset_simulation(p_group_id uuid) returns jsonb language plpgsql as $$
declare
  v_calls uuid[];
  v_firms uuid[];
  v_restore uuid[];
  v_dead uuid[];
  v_kept int[] := '{}';
  v_deleted_versions int[] := '{}';
  v_row record;
  v_proposals int;
  v_snapshots int;
begin
  if not exists (select 1 from firm_group where id = p_group_id) then raise exception 'group_not_found'; end if;
  perform pg_advisory_xact_lock(hashtext('script_version'));
  perform set_config('capzy.simulation_reset', 'on', true);

  select coalesce(array_agg(c.id), '{}'), coalesce(array_agg(distinct c.firm_id), '{}')
    into v_calls, v_firms
    from sales_call c join group_member m on m.firm_id = c.firm_id
   where m.group_id = p_group_id and c.is_simulated;

  -- Only firms whose present status came from a simulated call are put back.
  select coalesce(array_agg(f), '{}') into v_restore
    from unnest(v_firms) f
   where (select sc.call_id from status_change sc where sc.firm_id = f order by sc.at desc, sc.id desc limit 1) = any (v_calls);

  select coalesce(array_agg(distinct pc.proposal_id), '{}') into v_dead
    from script_proposal_call pc where pc.call_id = any (v_calls);

  delete from status_change where call_id = any (v_calls);
  delete from sales_call where id = any (v_calls) and is_simulated;     -- transcripts and doubts go with them
  delete from transcript_event where call_id = any (v_calls);

  -- A suggestion that still has supporting calls (another list, real calls) stays.
  select coalesce(array_agg(p.id), '{}') into v_dead
    from script_proposal p
   where p.id = any (v_dead) and not exists (select 1 from script_proposal_call pc where pc.proposal_id = p.id);

  for v_row in
    select sv.version, sv.proposal_id from script_version sv where sv.proposal_id = any (v_dead) order by sv.version desc
  loop
    if exists (select 1 from sales_call c where c.script_version = v_row.version)
       or exists (select 1 from script_version c where c.base_version = v_row.version)
       or exists (select 1 from script_proposal p where p.script_version = v_row.version and p.id <> all (v_dead)) then
      v_kept := v_kept || v_row.version;
      v_dead := array_remove(v_dead, v_row.proposal_id);
    else
      delete from script_proposal where script_version = v_row.version and id = any (v_dead);
      delete from script_version where version = v_row.version;
      v_deleted_versions := v_deleted_versions || v_row.version;
    end if;
  end loop;
  delete from script_proposal where id = any (v_dead);
  get diagnostics v_proposals = row_count;

  update firm_status s
     set status = case
           when is_do_not_contact(f.company_number, f.google_place_id, f.website_domain) then 'do_not_contact'
           else coalesce((select sc.to_status from status_change sc
                           where sc.firm_id = s.firm_id and sc.event = 'result_saved'
                           order by sc.at desc limit 1), 'new') end,
         reserved_by = null, reserved_until = null, callback_at = null, callback_owner = null, notes_missing = false
    from firm f
   where f.id = s.firm_id and s.firm_id = any (v_restore);

  -- The profile "at first contact" was taken by a simulated call: the first real call takes it again.
  delete from firm_profile_snapshot p
   where p.firm_id = any (v_firms) and not exists (select 1 from sales_call c where c.firm_id = p.firm_id);
  get diagnostics v_snapshots = row_count;

  return jsonb_build_object(
    'calls_removed', coalesce(array_length(v_calls, 1), 0),
    'firms_restored', coalesce(array_length(v_restore, 1), 0),
    'proposals_removed', v_proposals,
    'versions_removed', to_jsonb(v_deleted_versions),
    'kept_versions', to_jsonb(v_kept),
    'profiles_removed', v_snapshots);
end $$;

-- ---------------------------------------------------------------------------
-- ACCESS: server only, as everywhere else.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['transcript_event', 'call_transcript', 'call_doubt', 'script_proposal', 'script_proposal_call'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end $$;
revoke execute on all functions in schema public from anon, authenticated, public;
grant execute on all functions in schema public to service_role;
