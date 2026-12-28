-- A row trigger does not fire on TRUNCATE, so the permanent tables could be emptied in one
-- statement by the role the app uses. Two locks:
--   * the app's role loses the right to TRUNCATE them;
--   * a statement trigger refuses TRUNCATE for every role, the owner included.
-- The tables: the "do not contact" list, the status history, the profile at first contact, and
-- since 20261228231000 / 232000 also the calls and the script versions.

revoke truncate on do_not_contact, status_change, firm_profile_snapshot, sales_call, script_version
  from service_role, anon, authenticated;

create trigger do_not_contact_no_truncate before truncate on do_not_contact
  for each statement execute function forbid_change();
create trigger status_change_no_truncate before truncate on status_change
  for each statement execute function forbid_change();
create trigger firm_profile_snapshot_no_truncate before truncate on firm_profile_snapshot
  for each statement execute function forbid_change();
create trigger sales_call_no_truncate before truncate on sales_call
  for each statement execute function forbid_change();
create trigger script_version_no_truncate before truncate on script_version
  for each statement execute function forbid_change();
