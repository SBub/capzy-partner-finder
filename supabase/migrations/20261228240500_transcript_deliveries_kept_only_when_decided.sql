-- A transcript delivery is remembered only when its answer is final.
--
-- Two things were wrong:
--   * A transcript that arrived before the salesperson had saved the recording answer was turned
--     away (right), but its delivery id was used up. When the transcript service sent the same
--     delivery again after "agreed", it was answered "duplicate" and the transcript was lost.
--   * A delivery for a call nobody knows was written down for ever, one row per delivery id.
--     Whoever holds the webhook secret could fill the table without limit.
--
-- Now:
--   * "the recording question is not answered yet" (the call is open and still says not_asked) is
--     answered with the reason recording_not_answered and NOT remembered: the same delivery is
--     taken when it is sent again after "agreed". Once the call is closed without an answer, the
--     answer is final (recording_refused) and remembered, as before.
--   * a delivery for an unknown call is answered unknown_call and not stored. The decision was
--     "do not store" rather than "store and delete later": there is nothing to learn from such a row
--     that the server's request log does not already hold, and no clean-up job has to exist.
-- Everything else is unchanged: one delivery id is answered once, a second transcript for a call
-- is refused, made-up words are never attached to a real call.
create or replace function receive_transcript(
  p_event_id text, p_call_id uuid, p_source text, p_occurred_at timestamptz, p_lines jsonb, p_meta jsonb default '{}'::jsonb
) returns jsonb language plpgsql as $$
declare
  v_call sales_call%rowtype;
  v_prev transcript_event%rowtype;
  v_reason text;
  v_forget boolean := false;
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
    return jsonb_build_object('status', 'rejected', 'reason', v_reason);
  end if;

  -- A transcript may arrive after the result was saved: that is fine, the call is known.
  insert into call_transcript (call_id, event_id, source, is_simulated, meta, lines, line_count, occurred_at, delete_after)
  values (p_call_id, p_event_id, p_source, v_call.is_simulated, coalesce(p_meta, '{}'::jsonb), p_lines,
          jsonb_array_length(p_lines), p_occurred_at, v_call.started_at + interval '90 days');
  return jsonb_build_object('status', 'stored');
end $$;
