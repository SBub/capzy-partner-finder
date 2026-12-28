-- A call is one of the day-one records: who called which firm, when, with which script version,
-- and how it ended. Until now sales_call had no guard: a finished call could be rewritten or deleted
-- by any writer, and a real call could be relabelled as simulated (which opened its history to the
-- simulation reset).
--
-- From here on, enforced by a trigger on the table (so it holds for every writer, not only for the
-- functions of the app):
--   * a call is never deleted. One exception: the simulation reset (current_user is the reset role,
--     see 20261228230000) may delete a call that is itself marked simulated;
--   * firm, actor, script version, start time, "number checked", the recording answer and the
--     simulated mark never change after the call was opened;
--   * the result, the end time and the notes saved with the result can be filled only while the
--     call is still open. A closed call does not change at all;
--   * auto_run can only be switched on, on an open simulated call (start_simulated_call does that
--     right after opening the call).
-- Additive: one function, one trigger.

create function sales_call_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if current_user = 'capzy_simulation_reset' and old.is_simulated is true then
      return old;
    end if;
    raise exception 'DELETE on sales_call is not allowed: a call is a permanent record';
  end if;

  if old.ended_at is not null then
    raise exception 'UPDATE on sales_call is not allowed: this call is closed and its record is permanent';
  end if;
  if new.id is distinct from old.id
     or new.firm_id is distinct from old.firm_id
     or new.actor is distinct from old.actor
     or new.script_version is distinct from old.script_version
     or new.number_checked is distinct from old.number_checked
     or new.recording is distinct from old.recording
     or new.is_simulated is distinct from old.is_simulated
     or new.started_at is distinct from old.started_at then
    raise exception 'UPDATE on sales_call is not allowed: who, which firm, which script, when and how a call started are permanent';
  end if;
  if new.auto_run is distinct from old.auto_run and not (new.auto_run and new.is_simulated) then
    raise exception 'UPDATE on sales_call is not allowed: auto_run can only be switched on, for a simulated call';
  end if;
  return new;
end $$;

create trigger sales_call_permanent before update or delete on sales_call
  for each row execute function sales_call_guard();

revoke execute on function sales_call_guard() from anon, authenticated, public;
grant execute on function sales_call_guard() to service_role;
