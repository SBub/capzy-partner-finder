-- The size label now remembers HOW it was decided (website head count, or directors on Companies House),
-- and a firm that is not on Companies House takes its name from its own website.

-- Saves the size label and its basis together. p_basis is null when the size is not confirmed:
--   { "value": { "basis": "website" | "companies_house_directors", "count": n }, "source_url": text, "fetched_at": timestamptz }
-- Calling it again with the same basis changes nothing, so it is safe to call after every merge.
create function save_size_label(p_firm_id uuid, p_size_label text, p_basis jsonb)
returns void language plpgsql as $$
declare
  v_current fact%rowtype;
begin
  select * into v_current from fact
   where firm_id = p_firm_id and key = 'derived.size_basis' and superseded_at is null;

  if p_basis is null or p_basis = 'null'::jsonb then
    if found then
      update fact set superseded_at = now() where id = v_current.id;
    end if;
  elsif found and v_current.removed_at is null
        and v_current.value = p_basis->'value'
        and v_current.source_url is not distinct from p_basis->>'source_url' then
    update fact set fetched_at = (p_basis->>'fetched_at')::timestamptz where id = v_current.id;
  else
    if found then
      update fact set superseded_at = now() where id = v_current.id;
    end if;
    insert into fact (firm_id, key, status, value, is_estimate, source, source_url, fetched_at)
    values (p_firm_id, 'derived.size_basis', 'found', p_basis->'value', false, 'derived',
            p_basis->>'source_url', (p_basis->>'fetched_at')::timestamptz);
  end if;

  update firm set size_label = p_size_label where id = p_firm_id and size_label is distinct from p_size_label;
end $$;

-- Everything one reading of a website produces, saved together or not at all:
-- the website facts, the size label with its basis, and the practice name for a firm without a company number.
create function save_extraction(
  p_firm_id uuid, p_facts jsonb, p_size_label text, p_size_basis jsonb, p_practice_name text
) returns void language plpgsql as $$
begin
  perform save_website_facts(p_firm_id, p_facts, p_size_label);
  perform save_size_label(p_firm_id, p_size_label, p_size_basis);
  if coalesce(trim(p_practice_name), '') <> '' then
    -- A firm on Companies House keeps its registered name.
    update firm set name = trim(p_practice_name) where id = p_firm_id and company_number is null;
  end if;
end $$;

revoke execute on function save_size_label(uuid, text, jsonb) from anon, authenticated, public;
revoke execute on function save_extraction(uuid, jsonb, text, jsonb, text) from anon, authenticated, public;
grant execute on function save_size_label(uuid, text, jsonb) to service_role;
grant execute on function save_extraction(uuid, jsonb, text, jsonb, text) to service_role;
