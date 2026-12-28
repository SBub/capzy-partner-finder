-- Search, sixth part: a firm's website is now found by a web search and proven on the site's own pages.
-- One proof is "the site prints the firm's registered postcode and its name", saved as the fact
-- "web.postcode_match", so save_facts and firms_read_since must know that key.
-- "web.unread_site": a likely site that refuses automated readers, kept only for a person to open.
-- "web.url": the home address we read ourselves when the site was proven; the website reader starts there.
-- website_lookup.web_search_at: when the firm was last looked for by web search (not asked again for 30 days).

alter table website_lookup add column if not exists web_search_at timestamptz;

create or replace function save_facts(p_facts jsonb) returns void language plpgsql as $$
declare
  v_same jsonb;
  v_changed jsonb;
begin
  if exists (select 1 from jsonb_array_elements(p_facts) f
             where f->>'key' like 'web.%' and f->>'key' not in ('web.company_number', 'web.company_name_match', 'web.postcode_match', 'web.unread_site', 'web.url')) then
    raise exception 'website_facts_are_saved_by_save_website_facts';
  end if;

  with same as (
    update fact c set fetched_at = (f->>'fetched_at')::timestamptz
      from jsonb_array_elements(p_facts) f
     where c.firm_id = (f->>'firm_id')::uuid and c.key = f->>'key'
       and c.superseded_at is null and c.removed_at is null
       and c.status = f->>'status'
       and c.value is not distinct from nullif(f->'value', 'null'::jsonb)
       and c.is_estimate = coalesce((f->>'is_estimate')::boolean, false)
       and c.source = f->>'source'
       and c.source_url is not distinct from f->>'source_url'
       and c.quote is not distinct from f->>'quote'
       and c.page_snapshot_id is not distinct from (f->>'page_snapshot_id')::uuid
    returning c.firm_id, c.key
  )
  select coalesce(jsonb_agg(jsonb_build_object('firm_id', firm_id, 'key', key)), '[]'::jsonb) into v_same from same;

  select coalesce(jsonb_agg(f), '[]'::jsonb) into v_changed
    from jsonb_array_elements(p_facts) f
   where not exists (select 1 from jsonb_array_elements(v_same) s
                      where s->>'firm_id' = f->>'firm_id' and s->>'key' = f->>'key');

  update fact c set superseded_at = now()
    from jsonb_array_elements(v_changed) f
   where c.firm_id = (f->>'firm_id')::uuid and c.key = f->>'key' and c.superseded_at is null;

  insert into fact (firm_id, key, status, value, is_estimate, source, source_url, quote, page_snapshot_id, fetched_at)
  select (f->>'firm_id')::uuid, f->>'key', f->>'status', nullif(f->'value', 'null'::jsonb),
         coalesce((f->>'is_estimate')::boolean, false), f->>'source', f->>'source_url',
         f->>'quote', (f->>'page_snapshot_id')::uuid, (f->>'fetched_at')::timestamptz
    from jsonb_array_elements(v_changed) f;
end $$;

create or replace function firms_read_since(p_firm_ids uuid[], p_since timestamptz) returns setof uuid language sql stable as $$
  select distinct firm_id from fact
   where firm_id = any(p_firm_ids) and source = 'website' and key like 'web.%'
     and key not in ('web.company_number', 'web.company_name_match', 'web.postcode_match', 'web.unread_site', 'web.url')
     and superseded_at is null and fetched_at >= p_since;
$$;

-- Undoing a wrong website match also forgets the address found by web search.
create or replace function unmatch_website(p_firm_id uuid) returns void language plpgsql as $$
declare
  v_place text;
begin
  select google_place_id into v_place from firm where id = p_firm_id for update;
  delete from fact where firm_id = p_firm_id and (key like 'web.%' or key = 'derived.size_basis');
  delete from page_snapshot where firm_id = p_firm_id;
  update firm set google_place_id = null, website_domain = null, size_label = 'not_confirmed'
   where id = p_firm_id and company_number is not null;
  insert into website_lookup (firm_id, looked_up_at, outcome, rejected_place_id)
  values (p_firm_id, now(), 'rejected', v_place)
  on conflict (firm_id) do update
    set looked_up_at = now(), outcome = 'rejected', rejected_place_id = coalesce(excluded.rejected_place_id, website_lookup.rejected_place_id);
end $$;

-- A map listing held by another company of the same practice is not a "possible duplicate": its own outcome.
alter table website_lookup drop constraint website_lookup_outcome_check;
alter table website_lookup add constraint website_lookup_outcome_check
  check (outcome in ('found', 'not_found', 'possible', 'rejected', 'shared_with_sibling'));

-- When the firm was last looked up on Google by name and registered postcode (not asked again for 30 days).
-- Before this column, looked_up_at meant that for rows the web search had not touched yet.
alter table website_lookup add column if not exists place_lookup_at timestamptz;
update website_lookup set place_lookup_at = coalesce(city_lookup_at, case when web_search_at is null then looked_up_at end)
 where place_lookup_at is null;
