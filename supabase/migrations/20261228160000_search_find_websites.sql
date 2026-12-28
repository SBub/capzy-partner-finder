-- Search, third part: look a strong Companies House firm up on Google by its name and postcode,
-- and undo the match when the website it leads to prints another company's number.

-- One row per firm we looked up, so a repeat search does not pay Google again within 30 days.
-- rejected_place_id: a listing that turned out to be another company's; it is never attached again.
create table website_lookup (
  firm_id uuid primary key references firm (id) on delete cascade,
  looked_up_at timestamptz not null default now(),
  outcome text not null check (outcome in ('found', 'not_found', 'possible', 'rejected')),
  rejected_place_id text
);
alter table website_lookup enable row level security;
revoke all on table website_lookup from anon, authenticated;

-- The website attached to this firm belongs to another company: take the listing off again and
-- remove what was read from that site. The firm itself, its Companies House facts and its status stay.
create function unmatch_website(p_firm_id uuid) returns void language plpgsql as $$
declare
  v_place text;
begin
  select google_place_id into v_place from firm where id = p_firm_id for update;
  delete from fact where firm_id = p_firm_id and (key like 'web.%' or key = 'derived.size_basis');
  delete from page_snapshot where firm_id = p_firm_id;
  update firm set google_place_id = null, size_label = 'not_confirmed'
   where id = p_firm_id and company_number is not null;
  insert into website_lookup (firm_id, looked_up_at, outcome, rejected_place_id)
  values (p_firm_id, now(), 'rejected', v_place)
  on conflict (firm_id) do update
    set looked_up_at = now(), outcome = 'rejected', rejected_place_id = excluded.rejected_place_id;
end $$;

revoke execute on function unmatch_website(uuid) from anon, authenticated, public;
grant execute on function unmatch_website(uuid) to service_role;
