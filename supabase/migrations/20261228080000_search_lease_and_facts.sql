-- Search: a lease so two workers never run the same search step together,
-- and one all-or-nothing way to save facts found by a search.

-- Who is working on the run right now, and until when. Empty or in the past = free to take.
alter table search_run add column lease_owner uuid;
alter table search_run add column lease_until timestamptz;

-- Takes the lease on a running search, with the database clock. Returns the run, or nothing when
-- the search is not running or another worker holds it.
create function claim_search_run(p_run_id uuid, p_owner uuid, p_seconds int)
returns setof search_run language sql as $$
  update search_run
     set lease_owner = p_owner, lease_until = now() + make_interval(secs => p_seconds), heartbeat_at = now()
   where id = p_run_id and status = 'running' and (lease_until is null or lease_until < now())
  returning *;
$$;

revoke execute on function claim_search_run(uuid, uuid, int) from anon, authenticated, public;
grant execute on function claim_search_run(uuid, uuid, int) to service_role;

-- Saves facts from Companies House and the estimates built on them.
-- p_facts: [{ firm_id, key, status, value, is_estimate, source, source_url, fetched_at }]
-- A fact that did not change keeps its row and only gets the new date.
-- A fact that changed: the old row is marked superseded and a new row is added, together.
create function save_facts(p_facts jsonb) returns void language plpgsql as $$
declare
  v_same jsonb;
  v_changed jsonb;
begin
  if exists (select 1 from jsonb_array_elements(p_facts) f where f->>'key' like 'web.%') then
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

  insert into fact (firm_id, key, status, value, is_estimate, source, source_url, fetched_at)
  select (f->>'firm_id')::uuid, f->>'key', f->>'status', nullif(f->'value', 'null'::jsonb),
         coalesce((f->>'is_estimate')::boolean, false), f->>'source', f->>'source_url',
         (f->>'fetched_at')::timestamptz
    from jsonb_array_elements(v_changed) f;
end $$;

revoke execute on function save_facts(jsonb) from anon, authenticated, public;
grant execute on function save_facts(jsonb) to service_role;
