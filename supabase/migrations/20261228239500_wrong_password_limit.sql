-- One shared password and no limit on tries: the login form could be posted in a loop.
-- Wrong tries are now counted per address in the database, so the count holds across server
-- instances. The address is never stored: the app sends a keyed hash of it.
-- The numbers (how many, in how many minutes) are settings of the app, passed in on every call.

create table login_failure (
  id bigint generated always as identity primary key,
  ip_hash text not null,
  at timestamptz not null default now()
);
create index login_failure_ip_at_idx on login_failure (ip_hash, at desc);
alter table login_failure enable row level security;
revoke all on table login_failure from anon, authenticated;

-- How many wrong passwords this address sent in the last p_window_seconds.
create function wrong_password_count(p_ip_hash text, p_window_seconds int) returns int language sql stable as $$
  select count(*)::int from login_failure
   where ip_hash = p_ip_hash and at > now() - make_interval(secs => p_window_seconds);
$$;

-- Notes one wrong password and returns the new count for the window. Rows older than a day are
-- of no use to any window and are removed on the way.
create function note_wrong_password(p_ip_hash text, p_window_seconds int) returns int language plpgsql as $$
begin
  if coalesce(btrim(p_ip_hash), '') = '' then raise exception 'ip_hash_required'; end if;
  delete from login_failure where at < now() - interval '1 day';
  insert into login_failure (ip_hash) values (p_ip_hash);
  return wrong_password_count(p_ip_hash, p_window_seconds);
end $$;

revoke execute on function wrong_password_count(text, int), note_wrong_password(text, int) from anon, authenticated, public;
grant execute on function wrong_password_count(text, int), note_wrong_password(text, int) to service_role;
