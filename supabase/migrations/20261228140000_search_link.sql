-- Search, second part: read every known website once, then join a Google-only record to its
-- Companies House firm when the firm prints its company number on its own website.

-- save_facts now also saves "web.company_number": where on the firm's website its company number is printed.
-- That fact is a website fact, so it carries the exact quote and the saved page it came from.
create or replace function save_facts(p_facts jsonb) returns void language plpgsql as $$
declare
  v_same jsonb;
  v_changed jsonb;
begin
  if exists (select 1 from jsonb_array_elements(p_facts) f
             where f->>'key' like 'web.%' and f->>'key' <> 'web.company_number') then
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

-- Which of these firms have saved website pages.
create function firms_with_pages(p_firm_ids uuid[]) returns setof uuid language sql stable as $$
  select distinct firm_id from page_snapshot where firm_id = any(p_firm_ids);
$$;

-- Which of these firms had their website read (answers saved) since the given moment.
create function firms_read_since(p_firm_ids uuid[], p_since timestamptz) returns setof uuid language sql stable as $$
  select distinct firm_id from fact
   where firm_id = any(p_firm_ids) and source = 'website' and key like 'web.%' and key <> 'web.company_number'
     and superseded_at is null and fetched_at >= p_since;
$$;

-- Joins a record known only from Google to the Companies House firm it turned out to be, all or nothing.
-- The Companies House firm survives with its name and its status untouched; it receives the place ID,
-- the saved pages and the website facts. The Google-only record is removed (its links go with it).
-- Returns 'merged', or the reason nothing was done. Nothing is done when the Google-only record already
-- has sales history: then a person must decide.
create function merge_google_firm(p_google_firm uuid, p_ch_firm uuid) returns text language plpgsql as $$
declare
  g firm%rowtype;
  c firm%rowtype;
begin
  if p_google_firm = p_ch_firm then return 'same_record'; end if;
  perform 1 from firm where id in (p_google_firm, p_ch_firm) order by id for update;
  select * into g from firm where id = p_google_firm;
  if not found then return 'record_gone'; end if;
  select * into c from firm where id = p_ch_firm;
  if not found then return 'record_gone'; end if;
  if g.company_number is not null or g.google_place_id is null then return 'not_google_only'; end if;
  if c.company_number is null then return 'target_not_on_companies_house'; end if;
  if c.google_place_id is not null and c.google_place_id <> g.google_place_id then return 'target_has_another_listing'; end if;

  if exists (select 1 from firm_status s where s.firm_id = g.id
              and (s.status <> 'new' or s.reserved_by is not null or s.notes_missing or s.callback_at is not null))
     or exists (select 1 from status_change where firm_id = g.id)
     or exists (select 1 from sales_call where firm_id = g.id)
     or exists (select 1 from group_member where firm_id = g.id)
     or exists (select 1 from firm_profile_snapshot where firm_id = g.id) then
    return 'has_history';
  end if;

  update page_snapshot set firm_id = c.id where firm_id = g.id;
  -- Website facts move over, unless the surviving firm already has its own current answer for that key.
  update fact f set firm_id = c.id
   where f.firm_id = g.id and f.key like 'web.%'
     and (f.superseded_at is not null
          or not exists (select 1 from fact x where x.firm_id = c.id and x.key = f.key and x.superseded_at is null));
  insert into pool_member (city_key, firm_id, first_seen_run, last_seen_run)
  select city_key, c.id, first_seen_run, last_seen_run from pool_member where firm_id = g.id
  on conflict do nothing;
  update firm_link set state = 'same', decided_by = 'search: company number on the website', decided_at = now()
   where firm_a = least(g.id, c.id) and firm_b = greatest(g.id, c.id);

  delete from firm where id = g.id;
  update firm set google_place_id = g.google_place_id where id = c.id;
  return 'merged';
end $$;

revoke execute on function firms_with_pages(uuid[]) from anon, authenticated, public;
revoke execute on function firms_read_since(uuid[], timestamptz) from anon, authenticated, public;
revoke execute on function merge_google_firm(uuid, uuid) from anon, authenticated, public;
grant execute on function firms_with_pages(uuid[]) to service_role;
grant execute on function firms_read_since(uuid[], timestamptz) to service_role;
grant execute on function merge_google_firm(uuid, uuid) to service_role;
