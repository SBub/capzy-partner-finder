-- The database checks a stored analysis itself.
--
-- What was wrong: the checks on what the model answered (the doubt is one of the fixed list, the
-- quote is something the accountant said) were only in the application. save_analysis stored any
-- doubt type and any quote, so a bug above it or a second caller could store a doubt nobody raised.
--
-- Now:
--   * call_doubt.doubt_type is one of the fixed list (the ids of the playbook's doubts and answers,
--     plus "other"). The list is the same as DOUBT_TYPES in src/lib/learning/doubts.ts; a test
--     compares the two.
--   * save_analysis refuses the whole analysis when a doubt's quote is not an exact piece of the
--     line it points at in the stored transcript, or when that line was spoken by the salesperson or
--     is a note. Whitespace is treated as in the website quote check.
alter table call_doubt add constraint call_doubt_type_in_list check (doubt_type in (
  'client_trust', 'extra_work', 'cost', 'earnings', 'credit_score', 'commission_allowed', 'fca',
  'other_broker', 'new_company', 'percentage', 'other'));

create or replace function save_analysis(p_call_id uuid, p_doubts jsonb, p_rejected integer, p_model text)
returns boolean language plpgsql as $$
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
  return true;
end $$;
