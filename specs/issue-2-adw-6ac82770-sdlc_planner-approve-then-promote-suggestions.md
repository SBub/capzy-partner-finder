# Feature: Script page: approve suggestions one by one, then promote them together to a new version

## Metadata

issue_number: `2`
adw_id: `6ac82770`
issue_json: `{"number":2,"title":"Script page: approve suggestions one by one, then promote them together to a new version"}` (title only; the full body is in issue 2, and every requirement of it is restated below)

## Feature Description

On the Script page a sales lead decides on suggestions one at a time. Approving is a decision on one
suggestion and changes nothing in use. A separate button promotes every approved suggestion
together: it makes one new script version that holds all of them. Suggestions nobody decided on move
to the new version instead of being closed.

## User Story

As a sales lead
I want to approve several suggestions and then promote them in one step
So that I can accept more than one improvement and always see what is decided, waiting and in use

## Problem Statement

`approve_proposal` does two things in one step: it approves a suggestion and starts the next script
version. It then closes every other open suggestion as `superseded`. The page shows "To decide (0)"
and "Decided (5)", so the lead cannot tell what was applied and can never accept two suggestions.

## Solution Statement

Three database functions replace the single one: `approve_suggestion`, `withdraw_approval` and
`promote_approved`. All take the lock that every version-making function already takes.

- **States need no new status value.** `approved` without `result_version` is waiting; `approved`
  with `result_version` is promoted. Every row approved so far has a `result_version`, so no saved
  row changes. The app shows the second case as `promoted`.
- **The lead promotes what the screen showed.** The page sends the base version and, for each
  suggestion, its id and wording. The database compares them, under the lock, with what is waiting.
  An approval added, withdrawn or reworded in between gives `approvals_changed` and nothing changes.
- **Two promotes at once:** the second finds a newer version. If its suggestions all went into one
  version it gets that version back with `created: false`; otherwise it gets `script_changed`.
- **Undecided suggestions are carried.** `script_version` moves to the new version and the new column
  `raised_in_version` remembers where the calls were. Counts and quotes stay as they were. If the
  promoted script already answers the doubt, the suggestion is closed with that reason.
- **Only a function can write a decision.** Today the app's role may update any column of
  `script_proposal`. That was harmless while an approval had no effect without `approve_proposal`; now
  a hand-written "approved" would be promoted. The role keeps INSERT on the suggestion's own columns
  and UPDATE on the counts.
- **The old function stays** for the moment of a release when old code runs on the new schema
  (`docs/ci.md`). It now refuses while approvals wait, so it cannot leave them behind.
- **The simulation reset** must know that one version can hold several suggestions: it removes a
  version only when every suggestion in it goes.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `docs/ci.md`: the learning loop, the "one change per version" trade-off, who may write
  what. `AGENTS.md`: read only; read the guide in `node_modules/next/dist/docs/` on server actions.
- `supabase/migrations/20261228220000_*`, `20261228230000_*`, `20261228239800_*`, `20261228240200_*`,
  `20261228249000_*`: the present functions, triggers and the ownership rule. Never edit them.
- `src/lib/learning/proposals.ts`: suggestions, `applyChange`, approve and reject.
- `src/lib/learning/queries.ts`: `versionComparison` reads `script_version.change`.
- `src/lib/learning/settings.ts`, `src/lib/learning/index.ts`: texts and exports.
- `src/lib/actions/learning.ts`: server actions with the role check.
- `src/app/(app)/script/page.tsx`, `src/components/ScriptReview.tsx`,
  `src/components/suggestion-lines.ts`: the page and its wordings.
- `src/app/(app)/results/page.tsx`: the info text next to "Which script works".
- `src/components/SimulationControls.tsx` (also the pattern for a native `<dialog>`),
  `src/components/screen-text.ts`: wording about the reset.
- Unit tests: `src/lib/learning/proposals.test.ts`, `src/lib/learning/queries.test.ts`,
  `tests/results-numbers.test.ts`, `tests/lead-only-actions.test.ts`, `tests/suggestion-lines.test.ts`,
  `tests/screen-text.test.ts`; `tests/firm-page-tabs.test.ts` is the pattern for rendering.
- Database tests: `tests/learning.test.ts`, `tests/audit/r2-learning-loop.test.ts`.

### New Files

- `supabase/migrations/20261228249300_approve_then_promote.sql`
- `supabase/tests/approve_then_promote.test.sql`
- `tests/script-review.test.ts`

## Implementation Plan

### Phase 1: Foundation

The migration and its pgTAP test, proven on the scratch database, then applied locally.

### Phase 2: Core Implementation

The learning library and the server actions, with their unit tests.

### Phase 3: Integration

The Script page, the Results text, the database and audit tests, the README.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add the migration

- Check that `20261228249200` is still the highest number on `origin/develop`. If not, take the
  highest plus 100 and use that number everywhere below.
- Create `supabase/migrations/20261228249300_approve_then_promote.sql` with the content of
  "Appendix A", and `supabase/tests/approve_then_promote.test.sql` with "Appendix B". Both were run
  together on the scratch database while planning: all 230 pgTAP checks passed, 29 of them new.
- Run `yarn test:pgtap`. It must pass before the next step.

### 2. Apply it to the local database

- Write the backup, then apply. The main checkout is two directories up:
  `mkdir -p ../../agents/6ac82770 && docker exec supabase_db_app pg_dump -U postgres -d postgres -Fc > ../../agents/6ac82770/before-migration.dump`
  and check that the file is not empty. Then `supabase migration up`.
- From here the file is frozen: a correction is another new file.
- The owner's server may run the old code on this database. It keeps working (see Notes).

### 3. Library: `src/lib/learning/proposals.ts`

- `ProposalRow`: add `raised_in_version: number | null`.
- `ProposalView`: `status` becomes `"open" | "approved" | "promoted" | "rejected" | "superseded"`.
  `toViews` gives `promoted` for a row that is `approved` with a `result_version`. Add
  `raisedInVersion: number` (`raised_in_version ?? script_version`).
- Add pure `applyChanges(script, changes)`, built on `applyChange`. It sorts the changes into script
  order and applies them one after another, and returns the final content plus one entry per change
  (`stepId`, `title`, `before`, `after`, and the change itself). The order: position of the named
  step in the script (a step that is gone goes last); at one step, added lines before new steps; then
  the order given. Two new steps after the same step must keep that order: `applyChange` inserts
  directly after the named step, so the second one is inserted after the first new step.
- Add `approvedProposals(deps)`: rows with status `approved` and `result_version` null on the line's
  versions, read by `calls_raised` (descending), `created_at`, `id`, returned in script order. Use the
  same sort function as `applyChanges`, so the screen and the version agree.
- `refreshProposals`: read `raised_in_version` with the existing rows. For a carried suggestion
  (`raised_in_version` not null) skip both writes (counts and supporting calls): its counts belong to
  the version it was raised on. It still occupies the one place per version and doubt.
- `approveProposal(id, actor, editedText)`: keep the reading, `editedLines` and `text_required` logic;
  drop the script and summary work; call `approve_suggestion`. Result:
  `{ ok: true; approved: boolean; approvedBy: string }`.
- Add `withdrawApproval(id, actor)`: calls `withdraw_approval`. Result `{ ok: true; withdrawn: boolean }`.
- Add `promoteApproved(actor, { baseVersion, suggestions: { id, lines }[] })`:
  - refuse without the role and with an empty list (`nothing_approved`);
  - read the rows by id, whatever their status (a second press must reach the database and get the
    finished version back); a missing row is `approvals_changed`;
  - read the script of `baseVersion`, run `applyChanges` with the lines shown on the screen, and call
    `promote_approved` with `p_changes` in that order. Each entry has `proposal_id`, `doubt_type`,
    `action`, `step_id`, `step_title`, `added_lines`, `step_before`, `step_after`;
  - `p_summary`: today's sentence per change, joined with a space;
  - afterwards read `change` of the returned version, so the confirmation lists what was saved.
    Result: `{ ok: true; version; created; promotedBy; added: { stepTitle: string; lines: string[] }[] }`.
- `DecisionError` and `MESSAGES`: add
  - `already_promoted`: "This suggestion is already part of a script version and cannot be changed.";
  - `nothing_approved`: "No approved suggestion is waiting. Nothing was changed.";
  - `approvals_changed`: "The approved suggestions changed since you opened this page. Nothing was promoted. Look at the list again.";
  - reword `script_changed`: "A newer script version was started in the meantime. Nothing was changed; look at the page again."
- Nothing in the app calls `approve_proposal` any more.

### 4. Version comparison: `src/lib/learning/queries.ts`

- Replace `change` by `changes: {...}[]` (the same fields per entry). Read three stored shapes:
  `null` gives `[]`, an object with `changes` gives its entries, an older object gives one entry.
- Update the type, the comment ("The steps that changed ...") and the fixtures in `queries.test.ts`
  and `tests/results-numbers.test.ts`.

### 5. Server actions: `src/lib/actions/learning.ts`

- `approveProposalAction`: track `suggestion_decided` when `result.approved`.
- Add `withdrawApprovalAction(proposalId)` and `promoteApprovedAction({ baseVersion, suggestions })`.
  Same order as the others: `requireActor`, `isSalesLead`, then the input. Check the promote input
  with zod (integer version, 1 to 50 suggestions, UUID ids, non-empty text lines); a bad input answers
  `approvals_changed` and reaches nothing.
- Update the file comment: the database refuses again for approve, reject, withdraw and promote.
- Export `approvedProposals` from `src/lib/learning/index.ts` and correct its line on `proposals.ts`.

### 6. Unit tests for steps 3 to 5

- `proposals.test.ts`: `applyChanges` (script order; two changes in one step; two new steps after
  one step; the input script untouched); approve sends no script text; withdraw; promote sends every
  suggestion in script order with the wording shown; a second press returns the earlier version;
  each refusal gives its message; a carried suggestion keeps its counts on refresh; the views tell
  waiting from promoted.
- `queries.test.ts`: the three stored shapes of `change`.
- `tests/lead-only-actions.test.ts`: add withdraw and promote to `leadOnly` and to the mocks (approve
  now answers `{ ok, approved: false, approvedBy }`), and bad input for both.

### 7. Wordings: `src/components/suggestion-lines.ts`

- `decidedLine`: `promoted` reads "approved by TEST Lead, 5 Mar 2030, promoted in version 2" (and
  "approved with changed wording by ..."). For `superseded`, use the saved reason when it says that
  the new version already answers the doubt; older rows keep "closed by version N".
- `countLine(countsText, raisedInVersion?, version?)`: for a carried suggestion add
  " on version 1".
- Pure messages, tested in `tests/suggestion-lines.test.ts`:
  - approved: `Approved: "<doubt>". It waits to be promoted. The script in use did not change.`
  - approved by someone else first: `<name> approved this a moment ago, with the wording shown below.`
  - withdrawn: `Approval withdrawn: "<doubt>" is back under "To decide".`
  - rejected: `Rejected: "<doubt>". The script did not change.`
  - promoted: `Version 2 is in use from the next call. Added:` followed by one line per added
    sentence with its step; when `created` is false, start with `<name> promoted these a moment ago.`

### 8. The Script page

- `src/app/(app)/script/page.tsx`: load open, waiting (`approvedProposals`) and all. "Decided" holds
  `rejected`, `promoted` and `superseded` only.
- `src/components/ScriptReview.tsx`, left column, in this order:
  1. The message of the last action (`role="status"`). After an action move the focus to it
     (`tabIndex={-1}`), because the card that was pressed is gone.
  2. "To decide (N)": the cards as today.
  3. "Approved, waiting to be promoted (N)": per suggestion the doubt, where it goes, the final
     wording, who approved it, and a "Withdraw" button. When empty, one line: "Nothing is waiting.
     Approve a suggestion first."
  4. One primary button "Promote to version N+1", disabled while nothing waits. It opens a native
     `<dialog>` (as in `SimulationControls.tsx`) that lists the lines to be added per step in script
     order, says "Calls started after this use version N+1. Calls already started keep theirs.",
     and, when suggestions are open, "K undecided suggestions stay under To decide." Buttons: Cancel
     and "Promote to version N+1", disabled while saving.
  5. "Decided (N)", folded as today.
- Send exactly the ids and lines that are shown, with `version` as the base. On `approvals_changed` or
  `script_changed` close the dialog, show the message and call `router.refresh()`.
- Keep `key={proposal.id}` on the cards: a carried suggestion keeps a half-written wording.
- Update the component comments that describe one-step approval.

### 9. Render test: `tests/script-review.test.ts`

- Render `ScriptReview` with `prerender`, mocking `next/navigation`, `@/lib/actions/learning` and
  `@/lib/analytics/client`, as `tests/firm-page-tabs.test.ts` does. Check: with one open and two
  waiting suggestions the headings read "To decide (1)" and "Approved, waiting to be promoted (2)",
  the button reads "Promote to version 3" (version 2 in use) and is enabled, the dialog lists both
  lines in script order; with none waiting the button is disabled.

### 10. Results page and reset wording

- `settings.ts`: add `VERSION_SET_TEXT` = "A version can contain several changes, promoted together. The
  comparison shows the effect of the whole set, not of one change." and export it. In the InfoTip next
  to "Which script works" show it before `SIMULATOR_RULE_TEXT`, with `about="how to read this comparison"`.
- `SimulationControls.tsx`: "script versions approved from them" becomes "script versions made only
  from them"; "a script version that other calls already use" becomes "a script version that other
  calls or suggestions still use". `resetSummary`: "is kept: other calls or suggestions use it." Update
  `tests/screen-text.test.ts`.

### 11. Database tests: `tests/learning.test.ts`

- Add a small helper that promotes everything waiting on a line, reading it with `approvedProposals`.
- Split "two leads approve at the same moment ..." into:
  - two leads approve the same suggestion at once: one decision, no new version, the other suggestion
    still open; a salesperson is refused for approve, reject, withdraw and promote, in the app and by
    calling the database functions directly;
  - promote with two approved suggestions in different steps and a third left open: one version, both
    answers in script order, version 1 untouched, `change.changes` has both, the third is open on the
    new version with its old counts. Keep the existing checks on new calls, old calls and
    `versionComparison` (now `changes`).
- Add: withdraw before promote (the withdrawn one is not in the version and is open on it); a promoted
  suggestion cannot be withdrawn; approving between reading the list and promoting gives
  `approvals_changed` and no version.
- "reset removes only ...": approve, then promote. Add a reset case where a version holds two
  suggestions and only one rests on this list's calls: the version and both suggestions stay, and the
  version is in `keptVersions`.

### 12. Audit tests: `tests/audit/r2-learning-loop.test.ts`

- (c) "cannot be written for a version that has already been replaced": approve, then promote. Replace
  the old WEAK note by one line on what is guaranteed.
- (d) replace "two leads approve two DIFFERENT suggestions": both approvals stand and no version is
  made; then two leads promote at the same instant, 3 rounds: exactly one new version, one
  `created: true`, both answers in it once.
- (d) add: an approval and a promotion at the same instant, 3 rounds: afterwards the approval is either
  in the version or waiting, never lost.
- (d) "approve and reject at the same instant": one decision stands and there is no new version.
- (e) stays as it is. Add: a waiting approval survives a version that comes from the code.
- (f) approve, then promote in the middle of the call.
- (k) add withdraw and promote to both tests.

### 13. Documentation

- `README.md`: the row "Learning" in the trade-offs becomes "The AI suggests, a sales lead approves each
  change, and promotes the approved ones together as one script version." with the price "The
  comparison of two versions shows the effect of the set, not of one change." Also update: "The first
  calls teach ..." row, "Learns from calls" (approval creates no version, promotion does), the row
  "Two approvals at once" (now "Two promotions at once", `promote_approved`), and the row "The webhook,
  the AI analysis ..." (add the promotion).
- `docs/ci.md`: say that `script_proposal` takes only a new open suggestion and its counts from the
  app's role, and that decisions go through functions.

### 14. What the review phase opens

- `/script` as a sales lead and `/results`, at 1920x1080 and 375x667. `/script` shows the four parts of
  step 8 and "Script in use: version N". `/results`: the info text next to "Which script works".
- The review may not approve, withdraw or promote (the data is the owner's). If nothing is open or
  waiting there, the page shows the empty lines and a disabled button, and that is correct. The
  filled states are proven by steps 9, 11 and 12.

### 15. Validate

- Run every command under "Validation Commands".

## Testing Strategy

### Unit Tests

The order and content of a combined change, the messages, the role checks of the actions, the
stored shapes of `change`, and the rendered page (steps 6, 7 and 9).

### Test Coverage

- pgTAP, `approve_then_promote.test.sql`: refusals, permanence, carrying and write rights in the
  database. Nothing covers these today because the functions do not exist.
- Database, `tests/learning.test.ts`: several approvals in one version, withdraw, a call keeps its
  version, a salesperson is refused, the reset of a version with several suggestions.
- Database, `tests/audit/r2-learning-loop.test.ts`: real concurrency, which pgTAP cannot show.
- Unit, `proposals.test.ts`: script order, which the database does not check.
- Unit, `tests/script-review.test.ts`: the headings, the button state and the preview.
- No E2E test: the project has none.

### Edge Cases

- Two approved suggestions change the same step; two add a new step after the same step.
- Two leads approve one suggestion with different wording: the first wording stands.
- An approval is withdrawn and approved again with other words while a colleague's dialog is open.
- A second press on Promote, or a page left open since before the last promotion.
- A suggestion carried twice keeps the version it was raised on.
- A suggestion only Capzy can answer has no wording: it needs the lead's words.
- The script text changes in the code while approvals wait.
- An approval saved by the old code: it has a version and shows as promoted.

## Acceptance Criteria

- Approving one suggestion leaves the others under "To decide" and makes no version.
- Promote makes one version with all approved suggestions, in script order.
- Undecided suggestions stay open on the new version, or are closed with the stated reason that it
  already answers the doubt.
- An approval can be withdrawn until it is promoted, and never after.
- After each action the page says what was approved, what waits and what was promoted.
- Two promotes at once make exactly one version; no approval is lost or applied twice.
- Approve, reject, withdraw and promote are refused on the server and in the database for anyone who
  is not a sales lead.
- The Results page says that a comparison shows the effect of the set.
- The README no longer says "one change per script version".
- All validation commands pass.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn check:em-dash`: no em-dash in any file.
- `yarn lint`: ESLint.
- `yarn format:check`: Prettier, plans included.
- `yarn typecheck`: the changed types (`changes`, `promoted`) are used everywhere.
- `yarn test:unit`: steps 6, 7, 9 and 10.
- `SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SECRET_KEY=placeholder-not-a-key APP_PASSWORD=placeholder-not-a-password SESSION_SECRET=placeholder-session-secret-of-32-chars WEBHOOK_SECRET=placeholder-not-a-secret NEXT_TELEMETRY_DISABLED=1 yarn build`: the production build.
- `yarn test:pgtap`: the migration on a database built from nothing, with all pgTAP files.
- `yarn test:db`: the learning loop, the audit tests and every other database test.

## Notes

- **Checking the wording.** The guard on numbers, promises and links (`draftProblem`) runs when a
  suggestion is written, so every proposed line passed it before it can be approved. Words the lead
  types are not run through it, as today: for a doubt only Capzy can answer they must say something
  that is not in the approved answers. This plan keeps that rule and does not widen it.
- **Old code on the new schema.** It approves in one step as before, but is refused with "Another
  script version was approved ..." while approvals wait. Removing `approve_proposal` is a later
  migration, once no running code calls it.
- **Suggestions closed before this change** stay closed. They are saved decisions of the old rule and
  come back if the doubt keeps coming up.
- **A withdrawal leaves no history row** and sends no analytics event. The list of events stays at 15.
- **`script_version.proposal_id`** still names one suggestion (the first), because the existing guards
  read it as "came from a suggestion". The full set is found through `script_proposal.result_version`.
- No new library.

## Appendix A: the migration

```sql
-- Approve and promote are two steps.
--
-- Before: approving one suggestion started the next script version at once and closed every other
-- open suggestion, so a sales lead could never accept more than one.
--
-- Now:
--   * approve_suggestion    a decision on ONE suggestion. The script in use does not change.
--   * withdraw_approval     takes an approval back, until it is promoted.
--   * promote_approved      takes every approved suggestion that waits and makes ONE new version.
--
-- How a row reads: status 'approved' without result_version is waiting to be promoted; 'approved'
-- with result_version is part of that version. Every row approved before this migration has its
-- result_version already, so no saved row is changed here.
--
-- What must never go wrong, and where it is enforced:
--   * two leads promoting at once make one version       promote_approved (lock, then compare the base version)
--   * the lead promotes exactly what was on the screen   promote_approved compares ids and final wording
--   * no approval is lost or applied twice               every waiting row must be in the call; result_version is set once
--   * a promoted suggestion never changes                script_proposal_promoted_is_permanent
--   * a decision is made through a function only         the app's role may write the counts, nothing else
-- Additive: one column, five functions, one trigger; new bodies for three functions (same names,
-- arguments and answers), and reject_proposal now runs as the record writer.

-- The version whose calls raised the suggestion, when it was carried to a newer one. Null: its own
-- script_version. The counts of a carried suggestion belong to that version and stay as they were.
alter table script_proposal add column raised_in_version int references script_version (version);

-- Does this script text answer the doubt? The changed step names the doubts it answers.
create function script_answers_doubt(p_content jsonb, p_doubt text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select exists (
    select 1 from jsonb_path_query(p_content, 'lax $.steps[*].answersDoubts[*]') a where a = to_jsonb(p_doubt)
  );
$$;

-- Approve one suggestion, with its final wording. Two leads at once: one decision stands, the
-- second gets approved = false and the name of the first.
-- Errors: sales_lead_only, actor_required, proposal_not_found, proposal_closed, text_required.
create function approve_suggestion(p_id uuid, p_actor text, p_role text, p_final_lines jsonb, p_edited boolean)
returns jsonb language plpgsql as $$
declare v_p script_proposal%rowtype;
begin
  if p_role is distinct from 'sales_lead' then raise exception 'sales_lead_only'; end if;
  if coalesce(btrim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  -- The lock of every function that starts a version: an approval is before a promotion or after it.
  perform pg_advisory_xact_lock(hashtext('script_version'));
  select * into v_p from script_proposal where id = p_id for update;
  if not found then raise exception 'proposal_not_found'; end if;
  if v_p.status = 'approved' then
    return jsonb_build_object('approved', false, 'approved_by', v_p.decided_by);
  end if;
  if v_p.status <> 'open' then raise exception 'proposal_closed' using hint = v_p.status; end if;
  if p_final_lines is null or jsonb_typeof(p_final_lines) <> 'array' or jsonb_array_length(p_final_lines) = 0
     or jsonb_path_exists(p_final_lines, 'strict $[*] ? (@.type() != "string" || @ like_regex "^\\s*$")') then
    raise exception 'text_required';
  end if;
  update script_proposal
     set status = 'approved', decided_by = p_actor, decided_at = now(), final_lines = p_final_lines,
         edited = coalesce(p_edited, false), updated_at = now()
   where id = p_id;
  return jsonb_build_object('approved', true, 'approved_by', p_actor);
end $$;

-- Take an approval back: the suggestion is open again, with the wording first proposed.
-- Errors: sales_lead_only, actor_required, proposal_not_found, already_promoted, proposal_closed.
create function withdraw_approval(p_id uuid, p_actor text, p_role text) returns jsonb language plpgsql as $$
declare v_p script_proposal%rowtype;
begin
  if p_role is distinct from 'sales_lead' then raise exception 'sales_lead_only'; end if;
  if coalesce(btrim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  perform pg_advisory_xact_lock(hashtext('script_version'));
  select * into v_p from script_proposal where id = p_id for update;
  if not found then raise exception 'proposal_not_found'; end if;
  if v_p.status = 'open' then return jsonb_build_object('withdrawn', false); end if;
  if v_p.result_version is not null then raise exception 'already_promoted' using hint = v_p.result_version::text; end if;
  if v_p.status <> 'approved' then raise exception 'proposal_closed' using hint = v_p.status; end if;
  update script_proposal
     set status = 'open', decided_by = null, decided_at = null, final_lines = null, edited = null, updated_at = now()
   where id = p_id;
  return jsonb_build_object('withdrawn', true);
end $$;

-- Promote: one new version with every approved suggestion that waits on p_base.
--   p_content   the whole script text with all the changes applied (worked out by the app)
--   p_changes   one entry per suggestion, in script order:
--               { proposal_id, doubt_type, action, step_id, added_lines, step_before, step_after }
-- Pressing twice, or two leads at once: the second gets the same version back with created = false.
-- Errors: sales_lead_only, actor_required, content_required, nothing_approved, version_not_found,
--         script_changed (another version came first), approvals_changed (an approval was added,
--         withdrawn or reworded since the list was read), content_incomplete.
create function promote_approved(p_base int, p_actor text, p_role text, p_content jsonb, p_changes jsonb, p_summary text)
returns jsonb language plpgsql as $$
declare
  v_ids uuid[];
  v_line text;
  v_latest int;
  v_new int;
  v_done int;
  v_waiting int;
  v_same int;
begin
  if p_role is distinct from 'sales_lead' then raise exception 'sales_lead_only'; end if;
  if coalesce(btrim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  if p_content is null or jsonb_typeof(p_content) <> 'object' then raise exception 'content_required'; end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'array' or jsonb_array_length(p_changes) = 0 then
    raise exception 'nothing_approved';
  end if;
  select array_agg((c.value ->> 'proposal_id')::uuid order by c.ordinality) into v_ids
    from jsonb_array_elements(p_changes) with ordinality c;

  perform pg_advisory_xact_lock(hashtext('script_version'));
  select line into v_line from script_version where version = p_base;
  if not found then raise exception 'version_not_found'; end if;
  v_latest := latest_script_version(v_line);
  if v_latest <> p_base then
    -- Someone was faster. When these very suggestions went into one version, that version is the answer.
    select min(result_version) into v_done from script_proposal where id = any (v_ids)
    having count(result_version) = cardinality(v_ids) and min(result_version) = max(result_version);
    if v_done is not null then
      return jsonb_build_object('version', v_done, 'created', false,
        'promoted_by', (select approved_by from script_version where version = v_done));
    end if;
    raise exception 'script_changed' using hint = v_latest::text;
  end if;

  perform 1 from script_proposal where script_version = p_base and status in ('open', 'approved') order by id for update;
  select count(*) into v_waiting from script_proposal
   where script_version = p_base and status = 'approved' and result_version is null;
  if v_waiting = 0 then raise exception 'nothing_approved'; end if;
  select count(distinct p.id) into v_same
    from jsonb_array_elements(p_changes) c join script_proposal p on p.id = (c ->> 'proposal_id')::uuid
   where p.script_version = p_base and p.status = 'approved' and p.result_version is null
     and p.final_lines = c -> 'added_lines';
  if v_same <> v_waiting or jsonb_array_length(p_changes) <> v_waiting then raise exception 'approvals_changed'; end if;
  if exists (select 1 from script_proposal p where p.id = any (v_ids) and not script_answers_doubt(p_content, p.doubt_type)) then
    raise exception 'content_incomplete';
  end if;

  v_new := v_latest + 1;
  -- proposal_id keeps pointing at one suggestion (the first): the guards read it as "came from a
  -- suggestion". The full set is script_proposal.result_version.
  insert into script_version (version, line, content, change_summary, change_reason, base_version, approved_by, proposal_id, change, based_on_simulated_calls)
  select v_new, v_line, p_content, p_summary, string_agg(p.reason, E'\n' order by array_position(v_ids, p.id)), p_base, p_actor,
         v_ids[1], jsonb_build_object('changes', p_changes), bool_or(p.simulated_calls_raised > 0)
    from script_proposal p where p.id = any (v_ids);
  update script_proposal set result_version = v_new, updated_at = now() where id = any (v_ids);

  -- What was not decided is not lost. A doubt the new version already answers is closed with that
  -- reason; everything else moves on to the new version and stays open.
  update script_proposal
     set status = 'superseded', decided_at = now(), updated_at = now(),
         decision_reason = format('Version %s already answers this doubt. It is suggested again if it keeps coming up.', v_new)
   where script_version = p_base and status = 'open' and script_answers_doubt(p_content, doubt_type);
  update script_proposal
     set script_version = v_new, raised_in_version = coalesce(raised_in_version, script_version), updated_at = now()
   where script_version = p_base and status = 'open';
  return jsonb_build_object('version', v_new, 'created', true, 'promoted_by', p_actor);
end $$;

-- A suggestion that went into a version is part of a permanent record.
create function script_proposal_promoted_is_permanent() returns trigger language plpgsql as $$
begin
  raise exception 'UPDATE on script_proposal is not allowed: this suggestion is part of version %, it is permanent', old.result_version;
end $$;
create trigger script_proposal_promoted_is_permanent before update on script_proposal
  for each row when (old.result_version is not null) execute function script_proposal_promoted_is_permanent();

-- A version that did not come from a suggestion (the script text changed in the code) closes the open
-- suggestions, as before. An approval that waits is a decision a lead made: it moves on to the new
-- version and still waits, so it is neither lost nor applied without a promotion.
create or replace function script_version_closes_open_suggestions() returns trigger language plpgsql as $$
begin
  if new.proposal_id is not null then return new; end if;
  update script_proposal p
     set status = 'superseded', decided_at = now(), updated_at = now(),
         decision_reason = format('Version %s replaced the script this suggestion was made for. The doubt is counted afresh under the new version and is suggested again if it keeps coming up.', new.version)
   where p.status = 'open'
     and p.script_version in (select v.version from script_version v where v.line = new.line and v.version < new.version);
  update script_proposal p
     set script_version = new.version, raised_in_version = coalesce(p.raised_in_version, p.script_version), updated_at = now()
   where p.status = 'approved' and p.result_version is null
     and p.script_version in (select v.version from script_version v where v.line = new.line and v.version < new.version);
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Functions that already belong to the no-login roles. The right to act for their owners is taken for
-- these statements and given back at the end of the file.
-- ---------------------------------------------------------------------------
do $$
begin
  execute format('grant capzy_records, capzy_simulation_reset to %I with set true, inherit true', current_user);
  grant create on schema public to capzy_records;
end $$;

-- The one-step approval of the code before this change. It stays while that code may still run (a
-- release migrates first). One addition: it refuses while approvals wait, because it would start a
-- version without them. Remove it in a later migration, once no running code calls it.
create or replace function approve_proposal(
  p_id uuid, p_actor text, p_role text, p_content jsonb, p_final_lines jsonb, p_edited boolean, p_summary text, p_change jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_p script_proposal%rowtype;
  v_line text;
  v_latest int;
  v_new int;
begin
  if p_role is distinct from 'sales_lead' then raise exception 'sales_lead_only'; end if;
  if coalesce(trim(p_actor), '') = '' then raise exception 'actor_required'; end if;
  perform pg_advisory_xact_lock(hashtext('script_version'));
  select * into v_p from script_proposal where id = p_id for update;
  if not found then raise exception 'proposal_not_found'; end if;
  if v_p.status = 'approved' and v_p.result_version is not null then
    return jsonb_build_object('version', v_p.result_version, 'created', false, 'approved_by', v_p.decided_by);
  end if;
  if v_p.status <> 'open' then raise exception 'proposal_closed' using hint = v_p.status; end if;
  select line into v_line from script_version where version = v_p.script_version;
  v_latest := latest_script_version(v_line);
  if v_latest <> v_p.script_version then raise exception 'script_changed' using hint = v_latest::text; end if;
  if exists (select 1 from script_proposal w where w.script_version = v_latest and w.status = 'approved' and w.result_version is null) then
    raise exception 'script_changed' using hint = 'approved suggestions wait to be promoted';
  end if;
  if p_final_lines is null or jsonb_typeof(p_final_lines) <> 'array' or jsonb_array_length(p_final_lines) = 0 then
    raise exception 'text_required';
  end if;

  v_new := v_latest + 1;
  insert into script_version (version, line, content, change_summary, change_reason, base_version, approved_by, proposal_id, change, based_on_simulated_calls)
  values (v_new, v_line, p_content, p_summary, v_p.reason, v_latest, p_actor, p_id, p_change, v_p.simulated_calls_raised > 0);
  update script_proposal
     set status = 'approved', decided_by = p_actor, decided_at = now(), final_lines = p_final_lines,
         edited = coalesce(p_edited, false), result_version = v_new, updated_at = now()
   where id = p_id;
  update script_proposal
     set status = 'superseded', decided_at = now(), updated_at = now(),
         decision_reason = format('Version %s was approved first. One change per version; this doubt is suggested again if it keeps coming up.', v_new)
   where script_version = v_p.script_version and status = 'open';
  return jsonb_build_object('version', v_new, 'created', true, 'approved_by', p_actor);
end $$;

-- The simulation reset. Only the part about script versions differs from 20261228230000: a version can
-- now hold several suggestions, so it goes only when EVERY one of them goes, and otherwise it stays
-- with all of them.
create or replace function capzy_private.reset_simulation(p_group_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_calls uuid[];
  v_firms uuid[];
  v_restore uuid[];
  v_dead uuid[];
  v_kept int[] := '{}';
  v_deleted_versions int[] := '{}';
  v_version int;
  v_proposals int;
  v_before int;
  v_snapshots int;
begin
  if not exists (select 1 from firm_group where id = p_group_id) then raise exception 'group_not_found'; end if;
  perform pg_advisory_xact_lock(hashtext('script_version'));

  select coalesce(array_agg(c.id), '{}'), coalesce(array_agg(distinct c.firm_id), '{}')
    into v_calls, v_firms
    from sales_call c join group_member m on m.firm_id = c.firm_id
   where m.group_id = p_group_id and c.is_simulated;

  -- Only firms whose present status came from one of these simulated calls are put back.
  select coalesce(array_agg(f), '{}') into v_restore
    from unnest(v_firms) f
   where (select sc.call_id from status_change sc where sc.firm_id = f order by sc.at desc, sc.id desc limit 1) = any (v_calls);

  select coalesce(array_agg(distinct pc.proposal_id), '{}') into v_dead
    from script_proposal_call pc where pc.call_id = any (v_calls);

  delete from status_change where call_id = any (v_calls);
  delete from sales_call where id = any (v_calls) and is_simulated;     -- transcripts and doubts go with them
  delete from transcript_event where call_id = any (v_calls);

  -- A suggestion that still has supporting calls (another list, real calls) stays.
  select coalesce(array_agg(p.id), '{}') into v_dead
    from script_proposal p
   where p.id = any (v_dead) and not exists (select 1 from script_proposal_call pc where pc.proposal_id = p.id);

  select count(*) into v_before from script_proposal;
  for v_version in
    select distinct p.result_version from script_proposal p
     where p.id = any (v_dead) and p.result_version is not null order by 1 desc
  loop
    if exists (select 1 from sales_call c where c.script_version = v_version)
       or exists (select 1 from script_version c where c.base_version = v_version)
       or exists (select 1 from script_proposal p
                   where (p.script_version = v_version or p.result_version = v_version) and p.id <> all (v_dead)) then
      v_kept := v_kept || v_version;
      select coalesce(array_agg(p.id), '{}') into v_dead
        from script_proposal p where p.id = any (v_dead) and p.result_version is distinct from v_version;
    else
      delete from script_proposal where script_version = v_version and id = any (v_dead);
      delete from script_version where version = v_version;
      v_deleted_versions := v_deleted_versions || v_version;
    end if;
  end loop;
  delete from script_proposal where id = any (v_dead);
  select v_before - count(*) into v_proposals from script_proposal;

  -- A firm whose "do not contact" is real is refused by the guard here, and the whole reset fails
  -- with nothing changed. It cannot be in v_restore in the first place: its last status change
  -- would belong to a real call.
  update firm_status s
     set status = coalesce((select sc.to_status from status_change sc
                             where sc.firm_id = s.firm_id and sc.event = 'result_saved'
                             order by sc.at desc limit 1), 'new'),
         status_is_simulated = false,
         reserved_by = null, reserved_until = null, callback_at = null, callback_owner = null, notes_missing = false
   where s.firm_id = any (v_restore) and s.status_is_simulated;

  -- The profile "at first contact" was taken by a simulated call: the first real call takes it again.
  delete from firm_profile_snapshot p
   where p.firm_id = any (v_firms) and not exists (select 1 from sales_call c where c.firm_id = p.firm_id);
  get diagnostics v_snapshots = row_count;

  return jsonb_build_object(
    'calls_removed', coalesce(array_length(v_calls, 1), 0),
    'firms_restored', coalesce(array_length(v_restore, 1), 0),
    'proposals_removed', v_proposals,
    'versions_removed', to_jsonb(v_deleted_versions),
    'kept_versions', to_jsonb(v_kept),
    'profiles_removed', v_snapshots);
end $$;

-- ---------------------------------------------------------------------------
-- WHO MAY WRITE
-- ---------------------------------------------------------------------------
-- A decision is now worth something before a version exists, so the app's role must not be able to
-- write one. It keeps what the code writes directly: a new open suggestion, and the counts.
revoke insert, update on script_proposal from service_role;
grant insert (script_version, doubt_type, step_id, action, proposed_lines, wording_source, wording_note, reason,
              calls_raised, calls_analysed, simulated_calls_raised, simulated_calls_analysed, threshold)
  on script_proposal to service_role;
grant update (calls_raised, calls_analysed, simulated_calls_raised, simulated_calls_analysed, updated_at)
  on script_proposal to service_role;

do $$
declare
  v_fn regprocedure;
  v_name text;
begin
  foreach v_name in array array[
    'public.approve_suggestion(uuid, text, text, jsonb, boolean)',
    'public.withdraw_approval(uuid, text, text)',
    'public.promote_approved(integer, text, text, jsonb, jsonb, text)',
    'public.reject_proposal(uuid, text, text, text)'
  ] loop
    v_fn := v_name::regprocedure;
    execute format('alter function %s security definer set search_path = public, pg_temp', v_fn);
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role, %I', v_fn, current_user);
    execute format('alter function %s owner to capzy_records', v_fn);
  end loop;
  revoke all on function script_answers_doubt(jsonb, text), script_proposal_promoted_is_permanent() from public, anon, authenticated;
  grant execute on function script_answers_doubt(jsonb, text) to service_role, capzy_records;
  revoke create on schema public from capzy_records;
  execute format('revoke capzy_records, capzy_simulation_reset from %I granted by %I', current_user, current_user);
end $$;
```

## Appendix B: the pgTAP test

```sql
-- Approve, withdraw and promote: what the database itself refuses and keeps.
-- Fixture, all made-up and rolled back at the end: the script line 'pgtap-promote' (version -9500)
-- with four suggestions, ...f1 to ...f4.
begin;
select plan(29);

insert into public.script_version (version, line, content, approved_by) values
  (-9500, 'pgtap-promote', '{"steps": [{"id": "trust"}, {"id": "offer"}]}'::jsonb, 'starting version');
insert into public.script_proposal (id, script_version, doubt_type, step_id, action, proposed_lines, wording_source, reason,
  calls_raised, calls_analysed, simulated_calls_raised, simulated_calls_analysed, threshold)
select ('00000000-0000-0000-00a8-0000000000f' || n)::uuid, -9500, d, 'offer', 'add_line', '["made-up"]'::jsonb, 'model', 'reason ' || n, 3, 5, 3, 5, 3
  from (values (1, 'cost'), (2, 'earnings'), (3, 'fca'), (4, 'percentage')) v (n, d);

create function pg_temp.id(n int) returns uuid language sql as $$ select ('00000000-0000-0000-00a8-0000000000f' || n)::uuid $$;
create function pg_temp.change(n int, line text) returns jsonb language sql as
  $$ select jsonb_build_object('proposal_id', pg_temp.id(n), 'added_lines', jsonb_build_array(line)) $$;
create function pg_temp.content(variadic doubts text[]) returns jsonb language sql as
  $$ select jsonb_build_object('steps', jsonb_build_array(jsonb_build_object('id', 'offer', 'answersDoubts', to_jsonb(doubts)))) $$;

-- Who may decide ------------------------------------------------------------------------------
select throws_ok($$select public.approve_suggestion(pg_temp.id(1), 'pgtap ann', 'salesperson', '["a"]', false)$$,
  'P0001', 'sales_lead_only', 'a salesperson cannot approve');
select throws_ok($$select public.withdraw_approval(pg_temp.id(1), 'pgtap ann', 'salesperson')$$,
  'P0001', 'sales_lead_only', 'nor withdraw an approval');
select throws_ok($$select public.promote_approved(-9500, 'pgtap ann', 'salesperson', '{}', '[{}]', 's')$$,
  'P0001', 'sales_lead_only', 'nor promote');
select throws_ok($$select public.reject_proposal(pg_temp.id(1), 'pgtap ann', null, 'no')$$,
  'P0001', 'sales_lead_only', 'nor reject');
select throws_ok($$select public.approve_suggestion(pg_temp.id(1), 'pgtap ann', 'sales_lead', '["  "]', false)$$,
  'P0001', 'text_required', 'an approval needs words');
select throws_ok(
  $$select public.promote_approved(-9500, 'pgtap ann', 'sales_lead', pg_temp.content('cost'), jsonb_build_array(pg_temp.change(1, 'one')), 's')$$,
  'P0001', 'nothing_approved', 'nothing is promoted while nothing is approved');

-- Approve and withdraw ------------------------------------------------------------------------
select is(public.approve_suggestion(pg_temp.id(1), 'pgtap ann', 'sales_lead', '["one"]', true) ->> 'approved', 'true', 'a sales lead approves');
select is(public.approve_suggestion(pg_temp.id(1), 'pgtap bob', 'sales_lead', '["other"]', true),
  '{"approved": false, "approved_by": "pgtap ann"}'::jsonb, 'a second approval changes nothing and names the first');
select is((select string_agg(status, ',' order by id) from public.script_proposal where script_version = -9500),
  'approved,open,open,open', 'the other suggestions stay open');
select is(public.latest_script_version('pgtap-promote'), -9500, 'and no version was made');
select is(public.withdraw_approval(pg_temp.id(1), 'pgtap bob', 'sales_lead') ->> 'withdrawn', 'true', 'an approval can be withdrawn');
select is((select status || coalesce(decided_by, '-') || coalesce(final_lines::text, '-') from public.script_proposal where id = pg_temp.id(1)),
  'open--', 'and the suggestion is open again, with no trace of the decision');
select lives_ok($$select public.approve_suggestion(pg_temp.id(1), 'pgtap ann', 'sales_lead', '["one"]', false),
                         public.approve_suggestion(pg_temp.id(2), 'pgtap bob', 'sales_lead', '["two"]', false)$$, 'two suggestions are approved');

-- Promote -------------------------------------------------------------------------------------
select throws_ok(
  $$select public.promote_approved(-9500, 'pgtap ann', 'sales_lead', pg_temp.content('cost'), jsonb_build_array(pg_temp.change(1, 'one')), 's')$$,
  'P0001', 'approvals_changed', 'a list that misses an approval is refused');
select throws_ok(
  $$select public.promote_approved(-9500, 'pgtap ann', 'sales_lead', pg_temp.content('cost', 'earnings'),
      jsonb_build_array(pg_temp.change(1, 'one'), pg_temp.change(2, 'old wording')), 's')$$,
  'P0001', 'approvals_changed', 'and so is a wording that is not the approved one');
select throws_ok(
  $$select public.promote_approved(-9500, 'pgtap ann', 'sales_lead', pg_temp.content('cost'),
      jsonb_build_array(pg_temp.change(1, 'one'), pg_temp.change(2, 'two')), 's')$$,
  'P0001', 'content_incomplete', 'and a script text that leaves an approved answer out');
select throws_ok(
  $$select public.approve_proposal(pg_temp.id(3), 'pgtap ann', 'sales_lead', '{}', '["x"]', false, 's', '{}')$$,
  'P0001', 'script_changed', 'the old one-step approval cannot start a version past the waiting approvals');
select is(
  public.promote_approved(-9500, 'pgtap ann', 'sales_lead', pg_temp.content('cost', 'earnings', 'percentage'),
    jsonb_build_array(pg_temp.change(2, 'two'), pg_temp.change(1, 'one')), 's'),
  '{"version": -9499, "created": true, "promoted_by": "pgtap ann"}'::jsonb, 'all approved suggestions make one version');
select is(
  public.promote_approved(-9500, 'pgtap bob', 'sales_lead', pg_temp.content('cost', 'earnings', 'percentage'),
    jsonb_build_array(pg_temp.change(2, 'two'), pg_temp.change(1, 'one')), 's'),
  '{"version": -9499, "created": false, "promoted_by": "pgtap ann"}'::jsonb, 'the second press gets the same version back');
select is((select change_reason || '|' || base_version || '|' || jsonb_array_length(change -> 'changes') from public.script_version where version = -9499),
  E'reason 2\nreason 1|-9500|2', 'the version keeps its base, its changes and their reasons, in the order given');
select is((select string_agg(status || result_version, ',') from public.script_proposal where id in (pg_temp.id(1), pg_temp.id(2))),
  'approved-9499,approved-9499', 'both suggestions name the version they went into');
select is((select status || ' ' || script_version || ' ' || raised_in_version || ' ' || calls_raised from public.script_proposal where id = pg_temp.id(3)),
  'open -9499 -9500 3', 'an undecided suggestion moves to the new version, still open, and remembers where it was raised');
select matches((select status || ' ' || decision_reason from public.script_proposal where id = pg_temp.id(4)),
  '^superseded Version -9499 already answers', 'one the new version already answers is closed, with that reason');

-- Permanent afterwards ------------------------------------------------------------------------
select throws_ok($$select public.withdraw_approval(pg_temp.id(1), 'pgtap ann', 'sales_lead')$$,
  'P0001', 'already_promoted', 'a promoted approval cannot be withdrawn');
select throws_like($$update public.script_proposal set final_lines = '["changed"]' where id = pg_temp.id(1)$$,
  '%it is permanent%', 'nor changed, also not by the owner');

-- A version that comes from the code ----------------------------------------------------------
select public.approve_suggestion(pg_temp.id(3), 'pgtap ann', 'sales_lead', '["three"]', false);
insert into public.script_version (version, line, content, base_version, approved_by)
values (-9498, 'pgtap-promote', '{"steps": []}'::jsonb, -9499, 'code change');
select is((select status || ' ' || script_version || ' ' || raised_in_version || ' ' || final_lines from public.script_proposal where id = pg_temp.id(3)),
  'approved -9498 -9500 ["three"]', 'a waiting approval is not lost when the script changes in the code: it waits on the new version');

-- What the app's role may write directly -------------------------------------------------------
set local role service_role;
select throws_ok($$update public.script_proposal set status = 'approved' where script_version = -9498$$,
  '42501', null, 'the app''s role cannot write a decision');
select throws_ok(
  $$insert into public.script_proposal (script_version, doubt_type, status, step_id, action, proposed_lines, wording_source, reason,
      calls_raised, calls_analysed, simulated_calls_raised, simulated_calls_analysed, threshold)
    values (-9498, 'cost', 'approved', 'offer', 'add_line', '["x"]', 'model', 'r', 3, 3, 3, 3, 3)$$,
  '42501', null, 'nor a suggestion that is born approved');
select lives_ok($$update public.script_proposal set calls_raised = 4, updated_at = now() where script_version = -9498$$,
  'it can still bring the counts up to date');
reset role;

select * from finish();
rollback;
```
