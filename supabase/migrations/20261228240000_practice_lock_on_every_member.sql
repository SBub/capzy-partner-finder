-- The practice lock is taken on every member of the practice, not only on the smallest id.
--
-- What was wrong: the lock was one lock, on the smallest firm id of the practice as it looked when
-- the press arrived. If the practice grew while a press was still inside its transaction (a "same
-- firm" decision, an office or an officer saved in that instant), a second press on the other firm
-- worked out a different practice, took a different lock, could not see the first press's
-- reservation yet, and both calls started.
--
-- Now: one lock per member firm, taken in sorted order. Two practices that overlap in any member
-- share a lock, whatever each of them looked like when it was worked out. After the locks are held
-- the practice is worked out again; if it changed, the new members are locked too and the check is
-- repeated (at most 8 times; a practice that keeps changing longer than that is refused, and the
-- person presses again).
-- start_call, record_result and start_simulated_call all lock through this one function.
create or replace function lock_practice(p_firm_id uuid) returns uuid[] language plpgsql as $$
declare
  v_ids uuid[];
  v_locked uuid[] := '{}';
  v_id uuid;
begin
  for i in 1..8 loop
    select array_agg(x order by x) into v_ids from practice_firms(p_firm_id) x;
    if v_ids <@ v_locked then return v_ids; end if;
    foreach v_id in array v_ids loop
      if v_id <> all (v_locked) then
        perform pg_advisory_xact_lock(hashtextextended('practice:' || v_id::text, 0));
        v_locked := v_locked || v_id;
      end if;
    end loop;
  end loop;
  raise exception 'practice_changing' using hint = 'the practice of this firm changed several times in a row; try again';
end $$;
