-- A saved page stays what it was, and every website answer carries real proof.
--
-- 1. A saved page is a record. Its address, its text and its hash can never change; a new fetch is a
--    new row. (Before: the quote was checked when the fact was written, and the page could be given
--    other words afterwards.)
-- 2. A saved page may move to another firm only together with the facts that quote it. That is what
--    merging two records of one firm does. Checked at the end of the transaction: a page whose firm
--    changed must not be quoted by a fact of any other firm.
-- 3. In a website fact whose value is a list (the sectors), EVERY entry needs its own quote and its
--    own saved page. (Before: an entry without a quote was let through next to a proven one.)
-- 4. A quote has at least 5 characters after squeezing spaces. The number comes from the data: the
--    shortest honest quotes saved so far are one-word headings of 5 letters, and no saved quote is
--    shorter. src/lib/extract/settings.ts uses the same number.

create function page_snapshot_guard() returns trigger language plpgsql as $$
begin
  if new.id is distinct from old.id or new.url is distinct from old.url
     or new.content_text is distinct from old.content_text or new.content_hash is distinct from old.content_hash then
    raise exception 'saved_page_is_permanent: the address and the text of a saved page cannot change; a new fetch is a new row';
  end if;
  return new;
end $$;
create trigger page_snapshot_permanent before update on page_snapshot
  for each row execute function page_snapshot_guard();

create function page_snapshot_moves_with_its_facts() returns trigger language plpgsql as $$
begin
  if exists (select 1 from fact f where f.page_snapshot_id = new.id and f.firm_id <> new.firm_id)
     or exists (select 1 from fact f
                 where f.source = 'website' and f.firm_id <> new.firm_id and jsonb_typeof(f.value) = 'array'
                   and f.value @> jsonb_build_array(jsonb_build_object('page_snapshot_id', new.id::text))) then
    raise exception 'saved_page_is_quoted: a saved page cannot move to another firm while a fact of the first firm quotes it';
  end if;
  return null;
end $$;
create constraint trigger page_snapshot_moves_with_its_facts after update of firm_id on page_snapshot
  deferrable initially deferred for each row execute function page_snapshot_moves_with_its_facts();

create or replace function fact_website_quote_guard() returns trigger language plpgsql as $$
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

  -- The fact's own quote first, then every entry of a list value.
  v_checks := jsonb_build_array(jsonb_build_object('quote', new.quote, 'page_snapshot_id', new.page_snapshot_id));
  if jsonb_typeof(new.value) = 'array' then
    for v_entry in select e from jsonb_array_elements(new.value) e loop
      if jsonb_typeof(v_entry) <> 'object' then
        raise exception 'quote_required: every entry of the website fact % needs its own quote and saved page', new.key;
      end if;
      v_checks := v_checks || jsonb_build_array(v_entry);
    end loop;
  end if;

  for v_entry in select e from jsonb_array_elements(v_checks) e loop
    if nullif(v_entry ->> 'quote', '') is null or nullif(v_entry ->> 'page_snapshot_id', '') is null then
      raise exception 'quote_required: a found website fact needs a quote and the saved page it is on, also for every entry of a list (fact %)', new.key;
    end if;
    if (v_entry ->> 'page_snapshot_id') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      raise exception 'quote_page_of_another_firm: the page of fact % is not a saved page of this firm', new.key;
    end if;
    select p.firm_id, p.content_text into v_page_firm, v_page_text
      from page_snapshot p where p.id = (v_entry ->> 'page_snapshot_id')::uuid;
    if not found or v_page_firm is distinct from new.firm_id then
      raise exception 'quote_page_of_another_firm: the page of fact % is not a saved page of this firm', new.key;
    end if;
    v_quote := squash_whitespace(v_entry ->> 'quote');
    if length(v_quote) < 5 then
      raise exception 'quote_too_short: the quote of fact % has fewer than 5 characters, which proves nothing', new.key;
    end if;
    if position(v_quote in squash_whitespace(v_page_text)) = 0 then
      raise exception 'quote_not_on_page: the quote of fact % is not an exact piece of the saved page', new.key;
    end if;
  end loop;
  return new;
end $$;
