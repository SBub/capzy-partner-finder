-- A website fact can be saved as an estimate.
--
-- The number of accountants a website shows is sometimes printed ("our team of 12") and sometimes
-- counted from a list of names. In the second case the quote proves that the list is on the page,
-- not the number. The app now marks such a count as an estimate (src/lib/extract/verify.ts), and
-- this function keeps the mark instead of always writing "not an estimate".
-- Everything else in the function is as before. Facts saved earlier are not touched.
create or replace function save_website_facts(p_firm_id uuid, p_facts jsonb, p_size_label text)
returns void language plpgsql as $$
begin
  if exists (select 1 from jsonb_array_elements(p_facts) f
             where f->>'key' not like 'web.%' or f->>'key' = 'web.url') then
    raise exception 'only_website_facts';
  end if;

  update fact set superseded_at = now()
   where firm_id = p_firm_id and superseded_at is null
     and key in (select f->>'key' from jsonb_array_elements(p_facts) f);

  insert into fact (firm_id, key, status, value, is_estimate, source, source_url, quote, page_snapshot_id, fetched_at)
  select p_firm_id, f->>'key', f->>'status', nullif(f->'value', 'null'::jsonb),
         coalesce((f->>'is_estimate')::boolean, false), 'website',
         f->>'source_url', f->>'quote', (f->>'page_snapshot_id')::uuid, (f->>'fetched_at')::timestamptz
  from jsonb_array_elements(p_facts) f;

  update firm set size_label = p_size_label where id = p_firm_id;
end $$;
