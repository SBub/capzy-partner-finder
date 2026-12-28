#!/usr/bin/env bash
# OWNER-LEVEL, LOCAL ONLY. Puts the real script line and the call records back to "day zero" for a demo:
#   - every call is removed, with its transcript, doubts and transcript deliveries
#   - every suggestion is removed
#   - the script has exactly one version: number 1, holding the current starting script
#   - the status history and "profile at first contact" of the removed calls are removed, and the firms
#     they touched go back to "new" (no reservation, no call back, no "notes missing")
# Never touched: firms, facts, searches, lists, the do-not-contact list, and any firm whose
# "do not contact" is real.
#
# The app can never do this: these are permanent records and the database refuses the app's role.
# This runs as the database owner inside the local Supabase container, with the guards off for one
# transaction. It refuses to run unless the database is the local one, shows what it will remove, and
# asks for a typed confirmation.
#
#   bash scripts/dev-clean-slate.sh --dry-run            show the counts, change nothing
#   bash scripts/dev-clean-slate.sh                      show the counts, ask, then do it
#   bash scripts/dev-clean-slate.sh --also-real-calls    needed when calls that are not simulated exist
set -u
cd "$(dirname "$0")/.." || exit 2
CONTAINER="supabase_db_app"
DRY=0; REAL=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --also-real-calls) REAL=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

# Local only. The address the app uses must be this machine, and the local container must be running.
url="${SUPABASE_URL:-}"
if [ -z "$url" ] && [ -f .env.development ]; then
  url="$(grep -E '^SUPABASE_URL=' .env.development | head -1 | cut -d= -f2- | tr -d '"'"'"' ')"
fi
case "$url" in
  http://127.0.0.1*|http://localhost*|https://127.0.0.1*|https://localhost*) ;;
  *) echo "Refused: SUPABASE_URL is not the local database. This script only runs on the local one." >&2; exit 1 ;;
esac
if ! command -v docker >/dev/null 2>&1 || ! docker inspect "$CONTAINER" >/dev/null 2>&1; then
  echo "Refused: the local database container ($CONTAINER) is not running." >&2; exit 1
fi
run_sql() { docker exec -i "$CONTAINER" psql -U postgres -d postgres -X -q -At -v ON_ERROR_STOP=1 "$@"; }

echo "This will remove, from the LOCAL database:"
run_sql <<'SQL' || exit 1
select '  calls                       ' || count(*) || '  (simulated ' || count(*) filter (where is_simulated) || ', not simulated ' || count(*) filter (where not is_simulated) || ')' from public.sales_call;
select '  transcripts                 ' || count(*) from public.call_transcript;
select '  doubts                      ' || count(*) from public.call_doubt;
select '  transcript deliveries       ' || count(*) from public.transcript_event;
select '  suggestions                 ' || count(*) from public.script_proposal;
select '  script versions             ' || count(*) || '  (versions ' || coalesce(string_agg(version::text, ', ' order by version), 'none') || '), leaving version 1 only' from public.script_version where line = 'main';
select '  history rows of those calls ' || count(*) from public.status_change where call_id is not null or firm_id in (select firm_id from public.sales_call);
select '  profiles at first contact   ' || count(*) from public.firm_profile_snapshot;
select '  firms put back to "new"     ' || count(*) from public.firm_status s
 where (s.firm_id in (select firm_id from public.sales_call) or s.status <> 'new' or s.reserved_by is not null or s.callback_at is not null or s.notes_missing)
   and not (s.status = 'do_not_contact' and not s.status_is_simulated) and not exists (select 1 from public.firm f where f.id = s.firm_id and public.is_do_not_contact(f.company_number, f.google_place_id, f.website_domain));
select '  version 1 will hold the text of version ' || coalesce(max(version)::text, '(none saved: the app writes it at first use)') from public.script_version
 where line = 'main' and approved_by in ('starting version', 'code change');
select '  WARNING: version ' || version || ' was approved by a person (' || approved_by || ') and will be removed' from public.script_version
 where line = 'main' and approved_by not in ('starting version', 'code change');
select 'Not touched: ' || (select count(*) from public.firm) || ' firms, ' || (select count(*) from public.fact) || ' facts, '
    || (select count(*) from public.firm_group) || ' lists, ' || (select count(*) from public.do_not_contact) || ' do-not-contact records.';
SQL
real_calls="$(run_sql -c "select count(*) from public.sales_call where not is_simulated")" || exit 1
if [ "$real_calls" != "0" ] && [ "$REAL" -ne 1 ]; then
  echo "Refused: $real_calls call(s) are not simulated. Real calls are only removed with --also-real-calls." >&2; exit 1
fi
if [ "$DRY" -eq 1 ]; then echo "Dry run: nothing was changed."; exit 0; fi

printf 'Type "clean slate" to go on: '
read -r answer
if [ "$answer" != "clean slate" ]; then echo "Stopped: nothing was changed."; exit 1; fi

run_sql <<'SQL' || { echo "Failed: nothing was changed." >&2; exit 1; }
begin isolation level repeatable read;
set local lock_timeout = '10s';
-- Guards and foreign-key actions are off for this transaction only; every dependent row is deleted by hand.
set local session_replication_role = replica;
select pg_advisory_xact_lock(hashtext('script_version'));

create temp table t_touched on commit drop as
  select s.firm_id from public.firm_status s
   where (s.firm_id in (select firm_id from public.sales_call) or s.status <> 'new' or s.reserved_by is not null or s.callback_at is not null or s.notes_missing)
     and not (s.status = 'do_not_contact' and not s.status_is_simulated) and not exists (select 1 from public.firm f where f.id = s.firm_id and public.is_do_not_contact(f.company_number, f.google_place_id, f.website_domain));
create temp table t_text on commit drop as
  select content from public.script_version where line = 'main' and approved_by in ('starting version', 'code change') order by version desc limit 1;

delete from public.script_proposal_call;
delete from public.call_doubt;
delete from public.call_transcript;
delete from public.transcript_event;
delete from public.status_change where call_id is not null or firm_id in (select firm_id from public.sales_call);
delete from public.firm_profile_snapshot;
delete from public.sales_call;
update public.script_version set proposal_id = null where proposal_id is not null;
delete from public.script_proposal;
delete from public.script_version where line = 'main' and version <> 1;
update public.script_version
   set content = coalesce((select content from t_text), content), change_summary = 'Starting script, before any call.', change_reason = null,
       base_version = null, approved_by = 'starting version', approved_at = now(), proposal_id = null, change = null, based_on_simulated_calls = false
 where version = 1;
update public.firm_status s
   set status = 'new', status_is_simulated = false, reserved_by = null, reserved_until = null, callback_at = null, callback_owner = null, notes_missing = false
 where s.firm_id in (select firm_id from t_touched);

do $$
begin
  if (select count(*) from public.sales_call) <> 0 or (select count(*) from public.script_proposal) <> 0
     or (select count(*) from public.script_version where line = 'main') > 1 then
    raise exception 'clean slate did not reach the expected state; rolled back';
  end if;
end $$;
commit;
select 'Done. Calls: ' || (select count(*) from public.sales_call) || '. Suggestions: ' || (select count(*) from public.script_proposal)
    || '. Script versions: ' || (select coalesce(string_agg(version::text, ', '), 'none (the app writes version 1 at first use)') from public.script_version where line = 'main') || '.';
SQL
