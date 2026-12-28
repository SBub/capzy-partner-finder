-- Search, fourth part: a "possible duplicate" pair (same name and postcode) is joined when the listing's
-- own website also names the Companies House company. The proof is saved as the fact
-- "web.company_name_match", so save_facts and firms_read_since must know that key.

create or replace function save_facts(p_facts jsonb) returns void language plpgsql as $$
declare
  v_same jsonb;
  v_changed jsonb;
begin
  if exists (select 1 from jsonb_array_elements(p_facts) f
             where f->>'key' like 'web.%' and f->>'key' not in ('web.company_number', 'web.company_name_match')) then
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
     and key not in ('web.company_number', 'web.company_name_match')
     and superseded_at is null and fetched_at >= p_since;
$$;
