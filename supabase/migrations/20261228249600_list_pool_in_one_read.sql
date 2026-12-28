-- Everything the list rules read about the firms of one city, in one request.
--
-- What it replaces: the app read a city's pool in portions of 100 firms, table by table, each request
-- waiting for the one before: 68 requests for a city of 884 firms, 117 for one of 1,594. The queries
-- were fast; the waiting was not. With 200 ms per request, about the distance seen in production, that
-- took 14 and 25 seconds, and "Number needed" on the Firms page was that late.
--
-- The rules themselves stay in the app (src/lib/pick/rules.ts). This function only reads, decides
-- nothing, and runs with the caller's rights. It returns one JSON value on purpose: a set of rows
-- would be cut at the 1,000 rows the API allows.
--
-- A fact carries its key, status and value only: no quote and no address of a source.

create function public.list_pool(p_city_key text, p_fact_keys text[])
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  with pool as (
    select f.id, f.name, f.company_number, f.google_place_id, f.website_domain, f.legal_form, f.size_label
      from pool_member p
      join firm f on f.id = p.firm_id
     where p.city_key = p_city_key
  ),
  facts as (
    select x.firm_id,
           jsonb_object_agg(x.key, jsonb_build_object('key', x.key, 'status', x.status, 'value', x.value)) as by_key
      from fact x
     where x.firm_id in (select id from pool)
       and x.key = any (p_fact_keys)
       and x.superseded_at is null
       and x.removed_at is null
     group by x.firm_id
  ),
  offices as (
    select o.firm_id, jsonb_agg(o.address_key order by o.id) as address_keys
      from firm_office o
     where o.firm_id in (select id from pool)
     group by o.firm_id
  ),
  -- A link counts for both of its firms. 'different' is a person's decision that they are not one firm.
  links as (
    select l.firm_a as firm_id, l.firm_b as other, l.state, 1 as side, l.id
      from firm_link l where l.state in ('same', 'possible')
    union all
    select l.firm_b, l.firm_a, l.state, 2, l.id
      from firm_link l where l.state in ('same', 'possible')
  ),
  linked as (
    select k.firm_id,
           jsonb_agg(k.other order by k.side, k.id) filter (where k.state = 'same') as same_as,
           jsonb_agg(k.other order by k.side, k.id) filter (where k.state = 'possible') as possible_same_as
      from links k
     where k.firm_id in (select id from pool)
     group by k.firm_id
  ),
  -- Members of real lists only: an example (demo) list keeps nobody out.
  grouped as (
    select distinct m.firm_id
      from group_member m
      join firm_group g on g.id = m.group_id
     where not g.is_demo
  )
  select jsonb_build_object(
    'firms', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', pool.id,
               'name', pool.name,
               'company_number', pool.company_number,
               'google_place_id', pool.google_place_id,
               'website_domain', pool.website_domain,
               'legal_form', pool.legal_form,
               'size_label', pool.size_label,
               'status', coalesce(s.status, 'new'),
               'in_earlier_group', grouped.firm_id is not null,
               'facts', coalesce(facts.by_key, '{}'::jsonb),
               'address_keys', coalesce(offices.address_keys, '[]'::jsonb),
               'same_as', coalesce(linked.same_as, '[]'::jsonb),
               'possible_same_as', coalesce(linked.possible_same_as, '[]'::jsonb)
             ) order by pool.id), '[]'::jsonb)
        from pool
        left join firm_status s on s.firm_id = pool.id
        left join grouped on grouped.firm_id = pool.id
        left join facts on facts.firm_id = pool.id
        left join offices on offices.firm_id = pool.id
        left join linked on linked.firm_id = pool.id
    ),
    'partners', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'company_number', e.company_number,
               'website_domain', e.website_domain
             ) order by e.id), '[]'::jsonb)
        from existing_partner e
    ),
    'blocked', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'company_number', d.company_number,
               'google_place_id', d.google_place_id,
               'website_domain', d.website_domain
             ) order by d.id), '[]'::jsonb)
        from do_not_contact d
    )
  );
$$;

revoke all on function public.list_pool(text, text[]) from public, anon, authenticated;
grant execute on function public.list_pool(text, text[]) to service_role;
