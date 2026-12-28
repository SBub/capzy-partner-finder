-- Background work is written down where it is caused.
--
-- Before: the analysis of a transcript was started after the webhook's answer, best effort, and the
-- check for new suggestions ran after the analysis with its error swallowed. When either was cut off,
-- nothing in the database said that work was owed, until a person opened a page.
--
-- Now, and where it is recorded:
--   * "analyse this transcript"       the call_transcript row itself (status, attempts, claim), written by
--                                     receive_transcript. A second row could disagree with the status.
--   * "check suggestions for this     the new table suggestion_check, written by save_analysis in the
--      script version"                same transaction as the analysis.
--   * due_work                        the one place that says what is owed now, with the id of the event
--                                     to send. The id changes with every attempt, every retry by a person
--                                     and every 15 minutes of waiting, because the job runner drops a
--                                     repeated id for a day.
--
-- What must never go wrong, and where it is enforced:
--   * the same transcript under two delivery ids is one transcript    content_hash, receive_transcript
--   * a check asked for while one is running is not lost              requests, finish_suggestion_check
--   * a finished analysis is never redone                             claim_transcripts and save_analysis, as before
--   * a run that dies three times does not wait for ever              set_aside_stopped_analyses
-- Additive: one table, three columns, seven functions; new bodies for two functions (same names,
-- arguments, owner and grants; receive_transcript has one more reason, same_content). No saved row is
-- changed. The code of the last release keeps working: the checks it leaves open are done by the first sweep.

alter table call_transcript add column content_hash text;
alter table call_transcript add column requests int not null default 0;   -- how often a person asked for the analysis again
alter table call_transcript add column waiting_since timestamptz;         -- null: received_at
create unique index call_transcript_content_hash_key on call_transcript (content_hash) where content_hash is not null;

create table suggestion_check (
  id uuid primary key default gen_random_uuid(),
  -- With the version: reset_simulation removes versions made from simulated calls.
  script_version int not null references script_version (version) on delete cascade,
  requests int not null default 1,          -- how often it was asked for; a run closes only what it saw
  runs int not null default 0,
  waiting_since timestamptz not null default now(),
  last_requested_at timestamptz not null default now(),
  claimed_until timestamptz,
  last_error text,
  done_at timestamptz
);
-- One open check per script version. A finished one stays as a record; the next analysis opens a new one.
create unique index suggestion_check_open_key on suggestion_check (script_version) where done_at is null;

alter table suggestion_check enable row level security;
revoke all on suggestion_check from public, anon, authenticated, service_role;
grant select on suggestion_check to service_role;
grant select, insert, update, delete on suggestion_check to capzy_records;

-- The two replaced functions belong to the no-login role capzy_records. The right to act for it is taken
-- for these statements and given back at the end of the file.
do $$
begin
  execute format('grant capzy_records to %I with set true, inherit true', current_user);
  grant create on schema public to capzy_records;
end $$;

-- As in 20261228240500, plus: the same content for the same call under another delivery id is a
-- duplicate of the stored one. The call id is part of the hash, because two simulated calls can contain
-- the same words and both are right.
create or replace function receive_transcript(
  p_event_id text, p_call_id uuid, p_source text, p_occurred_at timestamptz, p_lines jsonb, p_meta jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_call sales_call%rowtype;
  v_prev transcript_event%rowtype;
  v_reason text;
  v_forget boolean := false;
  v_hash text;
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
    v_hash := encode(sha256(convert_to(p_call_id::text || ':' || p_lines::text, 'UTF8')), 'hex');
    -- The lock on the call makes two deliveries for it wait for each other.
    select * into v_call from sales_call where id = p_call_id for update;
    if not found then
      v_reason := 'unknown_call';
      v_forget := true;
    elsif v_call.recording = 'not_asked' and v_call.ended_at is null then
      v_reason := 'recording_not_answered';
      v_forget := true;
    elsif v_call.recording <> 'agreed' then
      v_reason := 'recording_refused';
    elsif v_call.result = 'not_recorded' then
      v_reason := 'call_not_recorded';
    elsif p_source = 'simulator' and not v_call.is_simulated then
      -- Made-up words are never attached to a real call.
      v_reason := 'simulated_transcript_for_real_call';
    elsif exists (select 1 from call_transcript t where t.call_id = p_call_id and t.content_hash = v_hash) then
      v_reason := 'same_content';
    elsif exists (select 1 from call_transcript t where t.call_id = p_call_id) then
      v_reason := 'call_already_has_transcript';
    end if;
  end if;

  if v_forget then
    delete from transcript_event where event_id = p_event_id;
    return jsonb_build_object('status', 'rejected', 'reason', v_reason, 'remembered', false);
  end if;
  if v_reason is not null then
    update transcript_event set outcome = 'rejected', reject_reason = v_reason where event_id = p_event_id;
    if v_reason = 'same_content' then
      return jsonb_build_object('status', 'duplicate', 'first_outcome', 'stored', 'reason', v_reason);
    end if;
    return jsonb_build_object('status', 'rejected', 'reason', v_reason);
  end if;

  -- A transcript may arrive after the result was saved: that is fine, the call is known.
  insert into call_transcript (call_id, event_id, source, is_simulated, meta, lines, line_count, occurred_at, delete_after, content_hash)
  values (p_call_id, p_event_id, p_source, v_call.is_simulated, coalesce(p_meta, '{}'::jsonb), p_lines,
          jsonb_array_length(p_lines), p_occurred_at, v_call.started_at + interval '90 days', v_hash);
  return jsonb_build_object('status', 'stored');
end $$;

-- As in 20261228240300, plus: the check for suggestions is asked for in the same transaction. Also when
-- the call has no doubts, because the number of analysed calls on an open suggestion changes too.
create or replace function save_analysis(p_call_id uuid, p_doubts jsonb, p_rejected integer, p_model text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_call sales_call%rowtype;
  v_lines jsonb;
  v_d jsonb;
  v_line jsonb;
  v_speaker text;
begin
  if p_doubts is null or jsonb_typeof(p_doubts) <> 'array' then raise exception 'doubts_must_be_a_list'; end if;
  update call_transcript
     set status = 'analysed', status_reason = null, claimed_until = null, analysed_at = now(), model = p_model,
         doubts_kept = jsonb_array_length(p_doubts), doubts_rejected = p_rejected
   where call_id = p_call_id and status <> 'analysed'
  returning lines into v_lines;
  if not found then return false; end if;
  select * into v_call from sales_call where id = p_call_id;

  for v_d in select d from jsonb_array_elements(p_doubts) d loop
    if (v_d ->> 'line_index') is null or (v_d ->> 'line_index') !~ '^[0-9]+$' then
      raise exception 'doubt_line_required';
    end if;
    -- line_index counts from 1, as the screen shows the lines.
    v_line := v_lines -> ((v_d ->> 'line_index')::int - 1);
    if v_line is null or jsonb_typeof(v_line) <> 'object' then
      raise exception 'doubt_quote_not_in_transcript: line % is not in the stored transcript', v_d ->> 'line_index';
    end if;
    v_speaker := lower(btrim(coalesce(v_line ->> 'speaker', '')));
    if v_speaker = 'note' or v_speaker like 'salesperson%'
       or v_speaker = lower(btrim(v_call.actor))
       or v_speaker = lower(btrim(regexp_replace(v_call.actor, ' #[0-9a-f]{6}$', ''))) then
      raise exception 'doubt_quote_not_in_transcript: line % was not spoken by the accountant', v_d ->> 'line_index';
    end if;
    if squash_whitespace(coalesce(v_d ->> 'quote', '')) = ''
       or position(squash_whitespace(v_d ->> 'quote') in squash_whitespace(coalesce(v_line ->> 'text', ''))) = 0 then
      raise exception 'doubt_quote_not_in_transcript: the quote is not an exact piece of line %', v_d ->> 'line_index';
    end if;
  end loop;

  delete from call_doubt where call_id = p_call_id;
  insert into call_doubt (call_id, script_version, is_simulated, doubt_type, quote, line_index, after_step, answered)
  select p_call_id, v_call.script_version, v_call.is_simulated, d->>'doubt_type', d->>'quote',
         (d->>'line_index')::int, nullif(d->>'after_step', ''), (d->>'answered')::boolean
    from jsonb_array_elements(p_doubts) d;

  insert into suggestion_check (script_version) values (v_call.script_version)
  on conflict (script_version) where done_at is null
  do update set requests = suggestion_check.requests + 1, last_requested_at = now();
  return true;
end $$;

-- Everything that is owed now, oldest first, with the id of the event to send.
--   p_line   only this script line, so tests and the team's script never see each other's work
--   p_ref    a call id: its transcript and the open check of its script version; a check id: that check.
--            The line is then ignored.
create function due_work(
  p_line text default 'main', p_ref uuid default null, p_max_attempts int default 3, p_limit int default 100
) returns table (kind text, ref uuid, script_version int, event_id text, waiting_since timestamptz)
language sql stable set search_path = public, pg_temp as $$
  select w.kind, w.ref, w.script_version,
         w.id_start || ':' || floor(extract(epoch from now() - w.since) / 900)::int, w.since
    from (
      select 'analyse' as kind, t.call_id as ref, c.script_version,
             format('analyse:%s:%s:%s', t.call_id, t.requests, t.attempts) as id_start,
             coalesce(t.waiting_since, t.received_at) as since
        from call_transcript t
        join sales_call c on c.id = t.call_id
        join script_version v on v.version = c.script_version
       where t.lines is not null
         and t.status in ('received', 'failed')
         and t.attempts < p_max_attempts
         and (t.claimed_until is null or t.claimed_until < now())
         and case when p_ref is null then v.line = p_line else t.call_id = p_ref end
      union all
      select 'suggest', s.id, s.script_version, format('suggest:%s:%s', s.id, s.runs), s.waiting_since
        from suggestion_check s
        join script_version v on v.version = s.script_version
       where s.done_at is null
         and (s.claimed_until is null or s.claimed_until < now())
         and case when p_ref is null then v.line = p_line
                  else s.id = p_ref or s.script_version = (select c.script_version from sales_call c where c.id = p_ref) end
    ) w
   order by w.since, w.ref
   limit p_limit;
$$;

-- How much is waiting and for how long. Work that has started and not finished still counts. A
-- transcript whose attempts are used up waits for a person, not for the worker: it is only in set_aside.
create function background_work_age(p_line text default 'main', p_max_attempts int default 3) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  with transcript as (
    select t.call_id as ref, coalesce(t.waiting_since, t.received_at) as since,
           t.status = 'failed' and t.attempts >= p_max_attempts
             and (t.claimed_until is null or t.claimed_until < now()) as aside
      from call_transcript t
      join sales_call c on c.id = t.call_id
      join script_version v on v.version = c.script_version
     where v.line = p_line and t.lines is not null and t.status in ('received', 'failed')
  ), waiting as (
    select 'analyse' as kind, ref, since from transcript where not aside
    union all
    select 'suggest', s.id, s.waiting_since
      from suggestion_check s join script_version v on v.version = s.script_version
     where v.line = p_line and s.done_at is null
  ), oldest as (
    select kind, since from waiting order by since, ref limit 1
  )
  select jsonb_build_object(
    'waiting', (select count(*) from waiting),
    'oldest_seconds', (select greatest(floor(extract(epoch from now() - since)), 0)::int from oldest),
    'oldest_kind', (select kind from oldest),
    'set_aside', (select count(*) from transcript where aside));
$$;

-- "Retry" by a person: the transcript waits again, with all its attempts. Only for a failed one that
-- nobody is working on; anything else is left alone and answered false.
create function request_analysis(p_call_id uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update call_transcript
     set status = 'received', status_reason = null, attempts = 0, requests = requests + 1,
         waiting_since = now(), claimed_until = null
   where call_id = p_call_id and status = 'failed' and lines is not null
     and (claimed_until is null or claimed_until < now());
  return found;
end $$;

-- A run that dies saves no reason. When that used up the last attempt, nothing would pick the transcript
-- up and the page would offer no Retry, so it is marked as failed here.
create function set_aside_stopped_analyses(p_line text default 'main', p_max_attempts int default 3) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_count int;
begin
  update call_transcript t
     set status = 'failed', status_reason = 'The analysis stopped before it finished, several times.', claimed_until = null
    from sales_call c join script_version v on v.version = c.script_version
   where c.id = t.call_id and v.line = p_line
     and t.status = 'received' and t.lines is not null and t.attempts >= p_max_attempts
     and (t.claimed_until is null or t.claimed_until < now());
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- One run at a time per check. Returns the row as claimed, or nothing.
create function claim_suggestion_check(p_id uuid, p_lease_seconds int default 600) returns setof suggestion_check
language sql security definer set search_path = public, pg_temp as $$
  update suggestion_check
     set runs = runs + 1, claimed_until = now() + make_interval(secs => p_lease_seconds)
   where id = p_id and done_at is null and (claimed_until is null or claimed_until < now())
  returning *;
$$;

-- Closes the check when nothing was asked for since the claim. Otherwise it stays open, waiting since
-- the last request, and the answer is false: it has to run again.
create function finish_suggestion_check(p_id uuid, p_requests int) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update suggestion_check set done_at = now(), claimed_until = null, last_error = null
   where id = p_id and done_at is null and requests = p_requests;
  if found then return true; end if;
  update suggestion_check set claimed_until = null, last_error = null, waiting_since = last_requested_at
   where id = p_id and done_at is null;
  return not found;   -- closed by another run, or gone with its script version: nothing is left to do
end $$;

-- A run that failed lets go, so the sweeper can send the check again at once.
create function release_suggestion_check(p_id uuid, p_error text) returns void
language sql security definer set search_path = public, pg_temp as $$
  update suggestion_check set claimed_until = null, last_error = left(p_error, 300)
   where id = p_id and done_at is null;
$$;

do $$
declare v_name text;
begin
  foreach v_name in array array[
    'public.due_work(text, uuid, integer, integer)',
    'public.background_work_age(text, integer)',
    'public.request_analysis(uuid)',
    'public.set_aside_stopped_analyses(text, integer)',
    'public.claim_suggestion_check(uuid, integer)',
    'public.finish_suggestion_check(uuid, integer)',
    'public.release_suggestion_check(uuid, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', v_name::regprocedure);
    execute format('grant execute on function %s to service_role, %I', v_name::regprocedure, current_user);
  end loop;
  -- Those that write belong to the record writer.
  foreach v_name in array array[
    'public.request_analysis(uuid)',
    'public.set_aside_stopped_analyses(text, integer)',
    'public.claim_suggestion_check(uuid, integer)',
    'public.finish_suggestion_check(uuid, integer)',
    'public.release_suggestion_check(uuid, text)'
  ] loop
    execute format('alter function %s owner to capzy_records', v_name::regprocedure);
  end loop;
  revoke create on schema public from capzy_records;
  execute format('revoke capzy_records from %I granted by %I', current_user, current_user);
end $$;
