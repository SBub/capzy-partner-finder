-- Core schema. The rules that must never break are enforced here, not only in app code.
-- Access: server only, with the service role key. No table is readable by anon or authenticated.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- FACTS SIDE: written by searches. A search never writes workflow state.
-- ---------------------------------------------------------------------------

-- One firm = one record for every city.
create table firm (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  company_number text unique,            -- Companies House number, when there is one
  google_place_id text unique,           -- the only Google field we keep
  website_domain text,                   -- lower case, no "www."
  legal_form text,                       -- 'ltd' | 'llp' | 'other' | null (not on Companies House)
  size_label text not null default 'not_confirmed'
    check (size_label in ('solo', 'small_team', 'larger_firm', 'not_confirmed')),
  call_label text not null default 'not_checked'
    check (call_label in ('not_checked', 'ok_to_call', 'do_not_call')),  -- official TPS / CTPS lists
  created_at timestamptz not null default now(),
  check (company_number is not null or google_place_id is not null)
);
create index firm_website_domain_idx on firm (website_domain);

-- A firm can have several offices.
create table firm_office (
  id uuid primary key default gen_random_uuid(),
  firm_id uuid not null references firm (id) on delete cascade,
  postcode text not null,
  address_key text not null,             -- normalised full address, used to count companies at it
  area text,                             -- what we show for sole traders instead of a full address
  source text not null check (source in ('companies_house', 'google_places')),
  unique (firm_id, address_key)
);

-- Probable duplicates wait here for a person. A merge is a row, so it can be undone.
create table firm_link (
  id uuid primary key default gen_random_uuid(),
  firm_a uuid not null references firm (id) on delete cascade,
  firm_b uuid not null references firm (id) on delete cascade,
  matched_on text[] not null,
  state text not null default 'possible' check (state in ('possible', 'same', 'different')),
  decided_by text,
  decided_at timestamptz,
  check (firm_a < firm_b),
  unique (firm_a, firm_b)
);

-- The text of a page as we fetched it. Quotes are checked against this exact text.
create table page_snapshot (
  id uuid primary key default gen_random_uuid(),
  firm_id uuid not null references firm (id) on delete cascade,
  url text not null,
  content_text text not null,
  content_hash text not null,
  fetched_at timestamptz not null default now()
);
create index page_snapshot_firm_idx on page_snapshot (firm_id, fetched_at desc);

-- Every fact has a source and a date. A website fact also has an exact quote.
create table fact (
  id uuid primary key default gen_random_uuid(),
  firm_id uuid not null references firm (id) on delete cascade,
  key text not null,                     -- see src/lib/facts.ts
  status text not null check (status in ('found', 'not_found')),
  value jsonb,
  is_estimate boolean not null default false,
  source text not null check (source in ('companies_house', 'google_places', 'website', 'derived')),
  source_url text,
  quote text,
  page_snapshot_id uuid references page_snapshot (id),
  fetched_at timestamptz not null,
  superseded_at timestamptz,             -- a newer fact replaced it
  removed_at timestamptz,                -- a check found it no longer matches its source
  removed_reason text,
  check (status = 'not_found' or source_url is not null),
  check (status = 'not_found' or source <> 'website' or (quote is not null and page_snapshot_id is not null))
);
create unique index fact_current_idx on fact (firm_id, key) where superseded_at is null;

-- One search per city at a time. Progress is saved, so a stopped search continues.
create table search_run (
  id uuid primary key default gen_random_uuid(),
  city_key text not null,                -- what was typed, lower case and trimmed
  city_label text not null,
  status text not null default 'running' check (status in ('running', 'done', 'failed')),
  step text not null default 'start',
  progress jsonb not null default '{}'::jsonb,
  missing_sources text[] not null default '{}',   -- e.g. {google_places} when its key is absent
  error text,
  started_by text,
  started_at timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  finished_at timestamptz
);
create unique index search_run_one_running_idx on search_run (city_key) where status = 'running';

-- The pool: every firm a search found in a city.
create table pool_member (
  city_key text not null,
  firm_id uuid not null references firm (id) on delete cascade,
  first_seen_run uuid references search_run (id),
  last_seen_run uuid references search_run (id),
  primary key (city_key, firm_id)
);

-- Firms that are already Capzy partners. Empty in the demo.
create table existing_partner (
  id uuid primary key default gen_random_uuid(),
  company_number text,
  website_domain text,
  added_by text,
  added_at timestamptz not null default now(),
  check (company_number is not null or website_domain is not null)
);

-- ---------------------------------------------------------------------------
-- WORKFLOW SIDE: written only by people's actions, through the functions below.
-- ---------------------------------------------------------------------------

-- "Do not contact" lives on its own, with no link to the firm row, so it survives
-- deleting and re-finding the firm.
create table do_not_contact (
  id uuid primary key default gen_random_uuid(),
  company_number text,
  google_place_id text,
  website_domain text,
  firm_name text,
  set_by text not null,
  set_at timestamptz not null default now(),
  check (company_number is not null or google_place_id is not null or website_domain is not null)
);

create function is_do_not_contact(p_company_number text, p_place_id text, p_domain text)
returns boolean language sql stable as $$
  select exists (
    select 1 from do_not_contact d
    where (d.company_number is not null and d.company_number = p_company_number)
       or (d.google_place_id is not null and d.google_place_id = p_place_id)
       or (d.website_domain is not null and d.website_domain = p_domain)
  );
$$;

-- Current state of a firm. A reservation is two columns, so it ends by itself after 1 hour.
create table firm_status (
  firm_id uuid primary key references firm (id) on delete cascade,
  status text not null default 'new'
    check (status in ('new', 'no_answer', 'call_back', 'joined', 'not_interested', 'do_not_contact')),
  reserved_by text,
  reserved_until timestamptz,
  callback_at timestamptz,
  callback_owner text,
  notes_missing boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Every status change, with who and when. Rows are never changed or deleted.
create table status_change (
  id uuid primary key default gen_random_uuid(),
  firm_id uuid not null,
  from_status text,
  to_status text not null,
  event text not null,                   -- 'call_started' | 'result_saved' | 'call_closed_without_result' | 'reopened'
  actor text not null,
  call_id uuid,
  at timestamptz not null default now()
);
create index status_change_firm_idx on status_change (firm_id, at);

-- What we knew about the firm at first contact. Saved once, never changed.
create table firm_profile_snapshot (
  firm_id uuid primary key,
  snapshot jsonb not null,
  taken_at timestamptz not null default now()
);

create table script_version (
  version int primary key,
  content jsonb not null,
  change_summary text,
  change_reason text,
  base_version int references script_version (version),
  approved_by text not null,
  approved_at timestamptz not null default now()
);

create table list_rules_version (
  version int primary key,
  settings jsonb not null,
  change_summary text,
  approved_by text not null,
  approved_at timestamptz not null default now()
);

-- A group of up to 20. UNIQUE (city_key, seq) makes "Next 20" pressed twice give one group.
create table firm_group (
  id uuid primary key default gen_random_uuid(),
  city_key text not null,
  seq int not null,
  rules_version int not null references list_rules_version (version),
  is_demo boolean not null default false,
  note text,                             -- e.g. "Only 7 solo firms passed the checks"
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (city_key, seq, is_demo)
);

create table group_member (
  group_id uuid not null references firm_group (id) on delete cascade,
  firm_id uuid not null references firm (id),
  position int not null,
  slot text not null check (slot in ('solo', 'small_team')),
  reason text not null,
  primary key (group_id, firm_id),
  unique (group_id, position)
);

create table sales_call (
  id uuid primary key default gen_random_uuid(),
  firm_id uuid not null references firm (id),
  actor text not null,
  script_version int not null references script_version (version),
  number_checked boolean not null,
  recording text not null check (recording in ('agreed', 'refused')),
  is_simulated boolean not null default true,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  -- 'not_recorded': the call was left open (browser closed) and closed by the system. Not a real result.
  result text check (result in ('joined', 'not_interested', 'call_back', 'do_not_contact', 'no_answer', 'not_recorded')),
  main_doubt text,
  not_interested_reason text,
  notes jsonb,
  check ((ended_at is null) = (result is null))
);
create unique index sales_call_one_open_idx on sales_call (firm_id) where ended_at is null;

-- ---------------------------------------------------------------------------
-- GUARDS
-- ---------------------------------------------------------------------------

create function forbid_change() returns trigger language plpgsql as $$
begin
  raise exception '% on % is not allowed: this record is permanent', tg_op, tg_table_name;
end $$;

create trigger do_not_contact_permanent before update or delete on do_not_contact
  for each row execute function forbid_change();
create trigger status_change_permanent before update or delete on status_change
  for each row execute function forbid_change();
create trigger firm_profile_snapshot_permanent before update or delete on firm_profile_snapshot
  for each row execute function forbid_change();

-- A firm that comes back after a new search starts as "do not contact" if it is on the list.
create function firm_status_on_insert() returns trigger language plpgsql as $$
begin
  insert into firm_status (firm_id, status)
  values (new.id,
          case when is_do_not_contact(new.company_number, new.google_place_id, new.website_domain)
               then 'do_not_contact' else 'new' end)
  on conflict (firm_id) do nothing;
  return new;
end $$;
create trigger firm_status_on_insert after insert on firm
  for each row execute function firm_status_on_insert();

-- "Do not contact" is the end: the status can never change again.
create function firm_status_guard() returns trigger language plpgsql as $$
begin
  if old.status = 'do_not_contact' and new.status <> 'do_not_contact' then
    raise exception 'do_not_contact is permanent';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger firm_status_guard before update on firm_status
  for each row execute function firm_status_guard();

-- ---------------------------------------------------------------------------
-- ACTIONS: each one saves its records in the same transaction, or nothing at all.
-- ---------------------------------------------------------------------------

-- Press Call: reserve the firm, save the profile (first contact only), open the call,
-- write the status change. Raises 'firm_taken' when someone else holds the firm.
create function start_call(
  p_firm_id uuid, p_actor text, p_script_version int,
  p_number_checked boolean, p_recording text, p_is_simulated boolean default true
) returns uuid language plpgsql as $$
declare
  v_firm firm%rowtype;
  v_status text;
  v_call_id uuid;
begin
  if coalesce(trim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  select * into v_firm from firm where id = p_firm_id;
  if not found then raise exception 'firm_not_found'; end if;
  if v_firm.call_label = 'do_not_call' then raise exception 'do_not_call'; end if;
  if is_do_not_contact(v_firm.company_number, v_firm.google_place_id, v_firm.website_domain) then
    raise exception 'do_not_contact';
  end if;

  -- After "no answer" the firm can be called again, but not on the same day (UK time).
  if exists (
    select 1 from status_change
     where firm_id = p_firm_id and event = 'result_saved' and to_status = 'no_answer'
       and (at at time zone 'Europe/London')::date = (now() at time zone 'Europe/London')::date
  ) then
    raise exception 'called_today';
  end if;

  update firm_status
     set reserved_by = p_actor, reserved_until = now() + interval '1 hour'
   where firm_id = p_firm_id
     and status in ('new', 'no_answer', 'call_back')
     and (reserved_by is null or reserved_until < now() or reserved_by = p_actor)
     and (status <> 'call_back' or callback_owner is null or callback_owner = p_actor)
  returning status into v_status;
  if not found then raise exception 'firm_taken'; end if;

  insert into firm_profile_snapshot (firm_id, snapshot)
  values (p_firm_id, jsonb_build_object(
    'firm', to_jsonb(v_firm),
    'facts', coalesce((
      select jsonb_object_agg(f.key, jsonb_build_object(
        'status', f.status, 'value', f.value, 'is_estimate', f.is_estimate,
        'source', f.source, 'source_url', f.source_url, 'quote', f.quote, 'fetched_at', f.fetched_at))
      from fact f where f.firm_id = p_firm_id and f.superseded_at is null and f.removed_at is null), '{}'::jsonb),
    'list_place', (
      select jsonb_build_object('group_id', g.id, 'city_key', g.city_key, 'seq', g.seq,
                                'rules_version', g.rules_version, 'position', m.position,
                                'slot', m.slot, 'reason', m.reason)
      from group_member m join firm_group g on g.id = m.group_id
      where m.firm_id = p_firm_id and not g.is_demo
      order by g.created_at desc limit 1)))
  on conflict (firm_id) do nothing;

  -- An earlier call left open (browser closed) is closed as "not recorded". We do not guess
  -- its result: the firm is flagged "notes missing" and the closing is written to the history.
  with closed as (
    update sales_call set ended_at = now(), result = 'not_recorded'
     where firm_id = p_firm_id and ended_at is null
    returning id, actor
  )
  insert into status_change (firm_id, from_status, to_status, event, actor, call_id)
  select p_firm_id, v_status, v_status, 'call_closed_without_result', actor, id from closed;
  if found then
    update firm_status set notes_missing = true where firm_id = p_firm_id;
  end if;

  insert into sales_call (firm_id, actor, script_version, number_checked, recording, is_simulated)
  values (p_firm_id, p_actor, p_script_version, p_number_checked, p_recording, p_is_simulated)
  returning id into v_call_id;

  insert into status_change (firm_id, from_status, to_status, event, actor, call_id)
  values (p_firm_id, v_status, v_status, 'call_started', p_actor, v_call_id);

  return v_call_id;
end $$;

-- Save the result of a call. Only the person who started the call can save it, and only once.
create function record_result(
  p_call_id uuid, p_actor text, p_result text,
  p_callback_at timestamptz default null, p_main_doubt text default null,
  p_not_interested_reason text default null, p_notes jsonb default null
) returns void language plpgsql as $$
declare
  v_call sales_call%rowtype;
  v_firm firm%rowtype;
  v_from text;
begin
  select * into v_call from sales_call where id = p_call_id for update;
  if not found then raise exception 'call_not_found'; end if;
  if v_call.ended_at is not null then raise exception 'result_already_saved'; end if;
  if v_call.actor <> p_actor then raise exception 'not_your_call'; end if;
  if p_result = 'call_back' and p_callback_at is null then raise exception 'callback_date_required'; end if;

  update sales_call
     set ended_at = now(), result = p_result, main_doubt = p_main_doubt,
         not_interested_reason = p_not_interested_reason, notes = p_notes
   where id = p_call_id;

  select status into v_from from firm_status where firm_id = v_call.firm_id for update;

  update firm_status
     set status = p_result,
         reserved_by = null, reserved_until = null,
         callback_at = case when p_result = 'call_back' then p_callback_at end,
         callback_owner = case when p_result = 'call_back' then p_actor end,
         notes_missing = (v_call.recording = 'refused' and p_notes is null and p_main_doubt is null
                          and p_result not in ('no_answer'))
   where firm_id = v_call.firm_id;

  insert into status_change (firm_id, from_status, to_status, event, actor, call_id)
  values (v_call.firm_id, v_from, p_result, 'result_saved', p_actor, p_call_id);

  if p_result = 'do_not_contact' then
    select * into v_firm from firm where id = v_call.firm_id;
    insert into do_not_contact (company_number, google_place_id, website_domain, firm_name, set_by)
    values (v_firm.company_number, v_firm.google_place_id, v_firm.website_domain, v_firm.name, p_actor);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- ACCESS: server only.
-- ---------------------------------------------------------------------------
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
    execute format('revoke all on table public.%I from anon, authenticated', t.tablename);
  end loop;
end $$;
revoke execute on all functions in schema public from anon, authenticated, public;
grant execute on all functions in schema public to service_role;

-- Version 1 of the list rules and of the script are added by the seed step of the app,
-- not here, so that their text lives in one place (src/lib/playbook).
