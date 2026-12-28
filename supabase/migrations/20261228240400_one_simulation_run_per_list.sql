-- "Simulate the list": one run per list at a time.
--
-- Before: every step of a run was safe to repeat, so two leads pressing Run on one list doubled
-- nothing, but both did the work, and with a real model both paid for the same conversations.
--
-- Now a run holds a lease on its list: one row per list with who holds it, when it last showed it
-- is alive, and when the lease runs out. Each step of a run takes or renews the lease in ONE
-- statement; a second person's step is answered with the holder's name and changes nothing. When
-- the run finishes it gives the lease back. A run that died (a closed tab, a crashed request)
-- simply stops renewing: after the expiry anyone may continue it, and nothing is lost because
-- every stage reads from the database what is already done.
create table simulation_run (
  group_id uuid primary key references firm_group (id) on delete cascade,
  run_by text not null check (btrim(run_by) <> ''),
  started_at timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  expires_at timestamptz not null
);
alter table simulation_run enable row level security;
revoke all on simulation_run from anon, authenticated;
grant select on simulation_run to service_role;

-- Takes the lease, or renews it for its holder. Answer: { "held": true } for the caller, or
-- { "held": false, "run_by": ..., "expires_at": ... } when someone else's lease is still fresh.
create function claim_simulation_run(p_group_id uuid, p_actor text, p_lease_seconds int default 90)
returns jsonb language plpgsql as $$
declare
  v_row simulation_run%rowtype;
begin
  if coalesce(btrim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  if p_lease_seconds is null or p_lease_seconds < 1 or p_lease_seconds > 3600 then raise exception 'lease_seconds_out_of_range'; end if;
  if not exists (select 1 from firm_group where id = p_group_id) then raise exception 'group_not_found'; end if;
  insert into simulation_run as r (group_id, run_by, expires_at)
  values (p_group_id, p_actor, now() + make_interval(secs => p_lease_seconds))
  on conflict (group_id) do update
     set run_by = excluded.run_by,
         started_at = case when r.run_by = excluded.run_by and r.expires_at > now() then r.started_at else now() end,
         heartbeat_at = now(),
         expires_at = excluded.expires_at
   where r.run_by = excluded.run_by or r.expires_at <= now()
  returning * into v_row;
  if found then return jsonb_build_object('held', true); end if;
  select * into v_row from simulation_run where group_id = p_group_id;
  -- Given back between the two statements: the caller asks again on the next step.
  if not found then return jsonb_build_object('held', false, 'run_by', null, 'expires_at', null); end if;
  return jsonb_build_object('held', false, 'run_by', v_row.run_by, 'expires_at', v_row.expires_at);
end $$;

-- Gives the lease back. Only the holder's own lease goes; anyone else's call changes nothing.
create function release_simulation_run(p_group_id uuid, p_actor text) returns boolean language plpgsql as $$
begin
  delete from simulation_run where group_id = p_group_id and run_by = p_actor;
  return found;
end $$;

revoke all on function claim_simulation_run(uuid, text, int) from public, anon, authenticated;
revoke all on function release_simulation_run(uuid, text) from public, anon, authenticated;
grant execute on function claim_simulation_run(uuid, text, int) to service_role;
grant execute on function release_simulation_run(uuid, text) to service_role;
