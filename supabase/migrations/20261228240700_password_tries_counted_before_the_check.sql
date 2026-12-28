-- The wrong-password limit: counted before the password is looked at, in one step.
--
-- What was wrong:
--   * the count was read first and written after the comparison, so guesses sent at the same
--     instant all passed the check;
--   * a right password did not clear the count;
--   * nothing limited a guesser who changes address on every try.
--
-- Now one function, called BEFORE the password is compared, decides and records in one step
-- (one lock, so tries at the same instant wait in turn):
--   * the address already has p_max tries inside its window: refused, reason "address";
--   * all addresses together already have p_global_max tries inside the short global window:
--     refused, reason "everyone" (the backstop against a guesser who rotates addresses);
--   * otherwise the try is written down and allowed; the app then compares the password.
-- A refused try is not written down, so a locked address is free again when its window has passed,
-- however often it knocks meanwhile. After a right password the app calls login_succeeded, which
-- removes that address's tries: they were not wrong guesses.
-- The numbers are settings of the app (see src/lib/auth/session.ts), passed in on every call.
create function login_try(
  p_ip_hash text, p_window_seconds int, p_max int, p_global_window_seconds int, p_global_max int
) returns jsonb language plpgsql as $$
declare
  v_mine int;
  v_all int;
begin
  if coalesce(btrim(p_ip_hash), '') = '' then raise exception 'ip_hash_required'; end if;
  if p_window_seconds < 1 or p_global_window_seconds < 1 or p_max < 1 or p_global_max < 1 then
    raise exception 'limit_out_of_range';
  end if;
  perform pg_advisory_xact_lock(hashtext('login_try'));
  delete from login_failure where at < now() - interval '1 day';
  select count(*) into v_mine from login_failure
   where ip_hash = p_ip_hash and at > now() - make_interval(secs => p_window_seconds);
  if v_mine >= p_max then
    return jsonb_build_object('allowed', false, 'reason', 'address', 'tries', v_mine);
  end if;
  select count(*) into v_all from login_failure where at > now() - make_interval(secs => p_global_window_seconds);
  if v_all >= p_global_max then
    return jsonb_build_object('allowed', false, 'reason', 'everyone', 'tries', v_mine);
  end if;
  insert into login_failure (ip_hash) values (p_ip_hash);
  return jsonb_build_object('allowed', true, 'reason', null, 'tries', v_mine + 1);
end $$;

create function login_succeeded(p_ip_hash text) returns void language sql as $$
  delete from login_failure where ip_hash = p_ip_hash;
$$;

create index if not exists login_failure_at_idx on login_failure (at);

revoke all on function login_try(text, int, int, int, int) from public, anon, authenticated;
revoke all on function login_succeeded(text) from public, anon, authenticated;
grant execute on function login_try(text, int, int, int, int) to service_role;
grant execute on function login_succeeded(text) to service_role;
