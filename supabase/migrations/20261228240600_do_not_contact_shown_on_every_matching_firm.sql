-- "Do not contact" is shown on every firm it covers, at once; and website_key reads three more spellings.
--
-- 1. Before: when a firm became "do not contact", another saved firm with the same website, registry
--    number or map listing (and not a sister company) was refused at the press on Call, which is
--    the part that protects the accountant. But its own status still said "new", so the list showed
--    it as free to call. Now a trigger on the do-not-contact list sets the status of every matching
--    firm in the same transaction as the record, with a history row by "system".
-- 2. website_key gave a wrong key for "//site/x" (empty), "https://name:word@site/" ("name") and
--    "site./" (kept the dot). No saved website is written that way; the function is now complete.
--    Order: scheme or leading "//", then path, then "name:word@", then port, then "www.", then
--    trailing dots. An empty result is null, which matches nothing.
create or replace function website_key(p_domain text) returns text language sql immutable as $$
  select nullif(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(
              regexp_replace(lower(btrim(p_domain)), '^([a-z][a-z0-9+.-]*:)?//', ''),
              '[/?#].*$', ''),
            '^.*@', ''),
          ':.*$', ''),
        '^www\.', ''),
      '\.+$', ''),
    '');
$$;

create function do_not_contact_marks_matching_firms() returns trigger language plpgsql as $$
begin
  with matching as (
    select s.firm_id, s.status as from_status
      from firm f join firm_status s on s.firm_id = f.id
     where (s.status <> 'do_not_contact' or s.status_is_simulated)
       and ((new.company_number is not null and upper(btrim(f.company_number)) = upper(btrim(new.company_number)))
         or (new.google_place_id is not null and f.google_place_id = new.google_place_id)
         or (new.website_domain is not null and website_key(f.website_domain) = website_key(new.website_domain)))
     order by s.firm_id
       for update of s
  ), marked as (
    update firm_status s set status = 'do_not_contact', status_is_simulated = false
      from matching m where s.firm_id = m.firm_id
    returning s.firm_id, m.from_status
  )
  insert into status_change (firm_id, from_status, to_status, event, actor)
  select firm_id, from_status, 'do_not_contact', 'matched_do_not_contact_list', 'system'
    from marked where from_status <> 'do_not_contact';
  return null;
end $$;
create trigger do_not_contact_marks_matching_firms after insert on do_not_contact
  for each row execute function do_not_contact_marks_matching_firms();
revoke all on function do_not_contact_marks_matching_firms() from public, anon, authenticated;
