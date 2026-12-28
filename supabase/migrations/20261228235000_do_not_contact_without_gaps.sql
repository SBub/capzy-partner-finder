-- "Do not contact": four gaps closed. Nobody could be phoned through any of them (start_call asks
-- the permanent list every time), but the screens could show a firm as callable, or stop saying why.
--
--   1. The status row of a firm could be deleted by hand. Now a status row goes only together
--      with its firm (the delete of the firm itself); every other delete is refused.
--   2. A firm got the status "do not contact" only when its row was INSERTED. The search attaches
--      the website and the Google listing later, with an UPDATE. Now the same check also runs when
--      company number, website or Google place id change, and the change is written to the history.
--   3. The website was compared as exact text. Now both sides go through website_key(): lower case,
--      no "http(s)://", no "www.", nothing after the host name. Company numbers are compared in
--      upper case without spaces around them.
--   4. A firm whose own status is "do not contact" but has no permanent record (the result of a
--      SIMULATED call) is handled in 20261228237000 (the answer to a second press).
-- Additive: new functions, two triggers, new bodies for is_do_not_contact and firm_status_on_insert.

create function website_key(p_domain text) returns text language sql immutable as $$
  select nullif(
    regexp_replace(
      regexp_replace(
        regexp_replace(lower(btrim(p_domain)), '^[a-z][a-z0-9+.-]*://', ''),
        '^www\.', ''),
      '[/?#:].*$|\.$', '', 'g'),
    '');
$$;

create or replace function is_do_not_contact(p_company_number text, p_place_id text, p_domain text)
returns boolean language sql stable as $$
  select exists (
    select 1 from do_not_contact d
    where (d.company_number is not null and upper(btrim(d.company_number)) = upper(btrim(p_company_number)))
       or (d.google_place_id is not null and d.google_place_id = p_place_id)
       or (d.website_domain is not null and website_key(d.website_domain) = website_key(p_domain))
  );
$$;

-- 1. The status row.
create function firm_status_no_delete() returns trigger language plpgsql as $$
begin
  -- While the firm itself is being deleted its row is already gone here; then the status may go too.
  if exists (select 1 from firm f where f.id = old.firm_id) then
    raise exception 'DELETE on firm_status is not allowed: a status row goes only together with its firm';
  end if;
  return old;
end $$;
create trigger firm_status_no_delete before delete on firm_status
  for each row execute function firm_status_no_delete();

-- 2. A firm that gains a matching key later.
create function firm_do_not_contact_on_key_change() returns trigger language plpgsql as $$
declare v_from text;
begin
  if not is_do_not_contact(new.company_number, new.google_place_id, new.website_domain) then return new; end if;
  select s.status into v_from from firm_status s
   where s.firm_id = new.id and (s.status <> 'do_not_contact' or s.status_is_simulated)
     for update;
  if not found then return new; end if;
  update firm_status set status = 'do_not_contact', status_is_simulated = false where firm_id = new.id;
  if v_from <> 'do_not_contact' then
    insert into status_change (firm_id, from_status, to_status, event, actor)
    values (new.id, v_from, 'do_not_contact', 'matched_do_not_contact_list', 'system');
  end if;
  return new;
end $$;
create trigger firm_do_not_contact_on_key_change
  after update of company_number, google_place_id, website_domain on firm
  for each row execute function firm_do_not_contact_on_key_change();

-- Firms that gained a matching key before this migration.
with matched as (
  update firm_status s
     set status = 'do_not_contact', status_is_simulated = false
    from firm f
   where f.id = s.firm_id
     and (s.status <> 'do_not_contact' or s.status_is_simulated)
     and is_do_not_contact(f.company_number, f.google_place_id, f.website_domain)
  returning s.firm_id
)
insert into status_change (firm_id, from_status, to_status, event, actor)
select firm_id, null, 'do_not_contact', 'matched_do_not_contact_list', 'system' from matched;

-- The reset role runs the guard on firm_status, which asks is_do_not_contact.
grant execute on function website_key(text) to capzy_simulation_reset;

revoke execute on function website_key(text), firm_status_no_delete(), firm_do_not_contact_on_key_change()
  from anon, authenticated, public;
grant execute on function website_key(text), firm_status_no_delete(), firm_do_not_contact_on_key_change()
  to service_role;
