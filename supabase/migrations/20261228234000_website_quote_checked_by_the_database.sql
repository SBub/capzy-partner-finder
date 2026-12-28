-- A website fact is shown to a salesperson with its quote as the proof. Until now only the app
-- checked that the quote is on the page (verifyQuote in src/lib/extract/verify.ts). The database
-- accepted any text as a quote, and a page that belongs to another firm, from any writer.
--
-- From here on a trigger on fact checks every FOUND WEBSITE fact when it is written:
--   * its page must be a saved page of the SAME firm;
--   * its quote must be an exact piece of that page's saved text. Runs of white space count as one
--     space on both sides, the same rule as normaliseWhitespace() in src/lib/extract/text.ts;
--   * when the value is a list whose entries carry their own quote and page (the sectors), each
--     entry is checked the same way.
-- A trigger on the table, not a check inside save_website_facts, because facts can also be
-- inserted directly. It fires on insert and when one of the checked columns is written; marking a
-- fact as replaced or removed does not run it again.
-- This proves the words are on the page. It does not prove they are true.
-- Additive: two functions, one trigger. Every website fact saved so far passes the rule.

-- One space for every run of white space, none at the ends. The class lists what JavaScript's \s matches.
create function squash_whitespace(p_text text) returns text language sql immutable as $$
  select btrim(regexp_replace(p_text, E'[\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+', ' ', 'g'), ' ');
$$;

create function fact_website_quote_guard() returns trigger language plpgsql as $$
declare
  v_entry jsonb;
  v_checks jsonb;
  v_page_firm uuid;
  v_page_text text;
  v_quote text;
begin
  if new.source <> 'website' or new.status <> 'found' then return new; end if;
  -- A missing quote or page, or a page that was never saved, is refused by the table's own
  -- constraints right after this trigger; they keep their own error.
  if new.quote is null or new.page_snapshot_id is null
     or not exists (select 1 from page_snapshot p where p.id = new.page_snapshot_id) then
    return new;
  end if;

  -- The fact's own quote first, then the quotes inside a list value.
  v_checks := jsonb_build_array(jsonb_build_object('quote', new.quote, 'page_snapshot_id', new.page_snapshot_id));
  if jsonb_typeof(new.value) = 'array' then
    for v_entry in select e from jsonb_array_elements(new.value) e loop
      if jsonb_typeof(v_entry) = 'object' and (v_entry ? 'quote' or v_entry ? 'page_snapshot_id') then
        v_checks := v_checks || jsonb_build_array(v_entry);
      end if;
    end loop;
  end if;

  for v_entry in select e from jsonb_array_elements(v_checks) e loop
    if nullif(v_entry ->> 'quote', '') is null or nullif(v_entry ->> 'page_snapshot_id', '') is null then
      raise exception 'quote_required: a found website fact needs a quote and the saved page it is on (fact %)', new.key;
    end if;
    select p.firm_id, p.content_text into v_page_firm, v_page_text
      from page_snapshot p where p.id = (v_entry ->> 'page_snapshot_id')::uuid;
    if not found or v_page_firm is distinct from new.firm_id then
      raise exception 'quote_page_of_another_firm: the page of fact % is not a saved page of this firm', new.key;
    end if;
    v_quote := squash_whitespace(v_entry ->> 'quote');
    if v_quote = '' or position(v_quote in squash_whitespace(v_page_text)) = 0 then
      raise exception 'quote_not_on_page: the quote of fact % is not an exact piece of the saved page', new.key;
    end if;
  end loop;
  return new;
end $$;

create trigger fact_website_quote_guard
  before insert or update of firm_id, source, status, value, quote, page_snapshot_id on fact
  for each row execute function fact_website_quote_guard();

revoke execute on function squash_whitespace(text), fact_website_quote_guard() from anon, authenticated, public;
grant execute on function squash_whitespace(text), fact_website_quote_guard() to service_role;
