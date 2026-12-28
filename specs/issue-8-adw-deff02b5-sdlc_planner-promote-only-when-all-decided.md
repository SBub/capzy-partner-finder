# Bug: Script page: promote only when every open suggestion is approved or rejected

## Metadata

issue_number: `8`
adw_id: `deff02b5`
issue_json: `{"number":8,"title":"Script page: promote only when every open suggestion is approved or rejected"}` (title only; the full body is in issue 8, and every requirement of it is restated below)

## Bug Description

On the Script page a sales lead can press "Promote to version N" while suggestions are still under
"To decide". The new version then starts half decided, and the undecided suggestions are carried to it.

Expected:

- While at least one suggestion is under "To decide", Promote is disabled and a line next to it says
  how many are left: "Decide the 2 remaining suggestions to promote."
- Nothing left to decide and at least one approved: Promote is enabled.
- Everything rejected (nothing to decide, nothing approved): the button is not shown.
- A suggestion without wording (only Capzy can answer) counts as undecided.
- Withdrawing an approval puts the suggestion back under "To decide", so Promote is disabled again.
- The database refuses too, whatever the screen shows, and the lead reads the same sentence.

## Problem Statement

Neither the page nor `promote_approved` asks whether an open suggestion exists for the version being
replaced. Both must, and the database must ask under the lock that every decision takes.

## Solution Statement

1. **Database, one new migration.** `promote_approved` counts the open suggestions of `p_base` under
   the lock and raises `suggestions_undecided`, with the count in the hint (the way `script_changed`
   gives its version). Its code that closed or carried undecided suggestions can no longer be reached
   and is removed.
2. **`reject_proposal` takes the same lock.** The issue says it already does; it does not. It locks
   only its own row. One line is added, so that all decisions and promotion wait for each other.
3. **Server.** `promoteApproved` turns the error and its count into the sentence the screen shows. One
   pure function words that sentence for both.
4. **Screen.** Promote is disabled with the line while something is open, enabled when nothing is open
   and something waits, and not rendered when both lists are empty.

Kept as it is: the carry-over in the trigger function `script_version_closes_open_suggestions`, which
runs when a version starts from a script change in the code. There a waiting approval moves to the new
version and open suggestions are closed as `superseded`. Only its comment changes.

## Steps to Reproduce

On made-up rows only, through the tests; never by clicking on the owner's data.

1. On a made-up script line, raise two suggestions, each from three analysed calls.
2. Approve one and leave the other open.
3. Call `promoteApproved` with what the page shows.
4. Now: a new version is created and the open suggestion moves to it. Expected: refused with
   `suggestions_undecided`, no new version, nothing moved.

The existing test "promote puts two approved suggestions into one version ... and the undecided one
moves on, still open" in `tests/learning.test.ts` asserts the faulty behaviour today.

## Root Cause Analysis

Carrying undecided suggestions was a deliberate rule of issue 2, not a slip, so it is built in at three
places:

- `promote_approved` (`20261228249300_approve_then_promote.sql`) checks only the approved suggestions.
  Its last two updates close or carry the open ones.
- `Promote` in `src/components/ScriptReview.tsx` is disabled only when `waiting.length === 0`; it uses
  `openCount` only for the dialog text "stays under To decide".
- Tests and README describe the carry-over as correct.

A check on the screen alone would not be enough: a call analysed while the lead decides can add a
suggestion after the page was read. The database can close that gap, because the insert trigger
`script_proposal_for_latest_version` already takes the lock `hashtext('script_version')` and holds it
until commit. A new suggestion is therefore either committed before the promotion counts, and blocks it,
or arrives after the new version and is refused with `script_changed`.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `docs/ci.md`: the learning rule; how a migration changes a function owned by
  `capzy_records`. `AGENTS.md`: read only.
- `supabase/migrations/20261228249300_approve_then_promote.sql`: the present `promote_approved`, the
  trigger function, and the pattern for taking and giving back the role. Never edit it.
- `supabase/migrations/20261228220000_learning_from_calls.sql`: the present body of `reject_proposal`.
  Never edit it.
- `supabase/migrations/20261228240200_suggestion_only_for_the_script_in_use.sql`: the insert trigger
  that takes the lock. Read only.
- `src/lib/learning/settings.ts`: texts shared by server and screens, with no imports, so the client
  component can use it.
- `src/lib/learning/proposals.ts`: `DecisionError`, `MESSAGES`, `promoteApproved`, comments on carrying.
- `src/lib/actions/learning.ts`: `promoteApprovedAction` passes the result through. Only its comment changes.
- `src/components/ScriptReview.tsx`: the `Promote` component and the "waiting" section.
- `src/app/(app)/script/page.tsx`: passes `open` and `waiting` already. No change.
- `tests/setup/fake-db.ts`: a made-up database error cannot carry a hint yet.
- `src/lib/learning/proposals.test.ts`, `tests/script-review.test.ts`, `tests/learning.test.ts`,
  `tests/audit/r2-learning-loop.test.ts`, `supabase/tests/approve_then_promote.test.sql`: tests to
  update and extend.

### New Files

- `supabase/migrations/20261228249400_promote_only_when_all_decided.sql` (highest number on
  `origin/develop` is `20261228249300`; check again before creating it, and add 100 to the highest).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the migration

- Start with a short comment: before, now, and which rule is enforced where.
- Take the role as `20261228249300` does, for `capzy_records` only: grant it to `current_user` with set
  true, inherit true; grant create on schema public to it. At the end revoke both, as that file does.
- `create or replace function promote_approved(...)`: same name, arguments and answers. Copy the body
  from `20261228249300` and write `security definer set search_path = public, pg_temp` in the
  definition, because `create or replace` drops them otherwise. Owner and grants are kept. Changes:
  - Declare `v_open int`. Directly after the `perform ... for update` of the open and approved rows, and
    before the `nothing_approved` check:

    ```sql
    select count(*) into v_open from script_proposal where script_version = p_base and status = 'open';
    if v_open > 0 then raise exception 'suggestions_undecided' using hint = v_open::text; end if;
    ```

  - The check stays after the `v_latest <> p_base` block, so that a second press still gets the finished
    version back with `created = false`, also when the new version has open suggestions by then.
  - Remove the last two updates (close as "already answers", carry to the new version).
  - Add `suggestions_undecided` (hint: how many) to the list of errors in the comment above.

- `create or replace function reject_proposal(...)`: same body, with `security definer`, the pinned
  `search_path`, and `perform pg_advisory_xact_lock(hashtext('script_version'));` after the argument
  checks and before the row is read (lock first, then row, as in approve and withdraw).
- `comment on function script_version_closes_open_suggestions() is ...`: a version that starts from a
  script change in the code is the only place where a suggestion is carried to a newer version: a
  waiting approval moves on, open suggestions are closed. Promote never carries, because it is refused
  while anything is undecided. Do not change the function.
- Do not touch `approve_proposal`: the code on `main` still calls it, and no code on `develop` does.
- No table, column, function or saved row is dropped or changed.

### 2. Update the pgTAP tests

In `supabase/tests/approve_then_promote.test.sql` (correct the number in `plan(...)`):

- Make fixture `...f3` (`fca`) one without wording: `proposed_lines` `[]`, `wording_source` `needs_capzy`.
- Add a helper in `pg_temp` that calls `promote_approved`, catches the exception and returns message and
  hint (`get stacked diagnostics ... = pg_exception_hint`), because `throws_ok` cannot see a hint.
- With all four open, promote now gives `suggestions_undecided` and 4, not `nothing_approved`.
- After two approvals: refused with 2. Keep the `approve_proposal` refusal here, while `...f3` is open.
- Reject `...f4`: refused with 1, and the one left is the suggestion without wording. Check that there
  is no new version and `...f3` has not moved. Reject `...f3`.
- Withdraw `...f1`: refused with 1. Approve it again with the wording "one".
- Then the existing `approvals_changed`, `content_incomplete`, success and second-press tests.
- Replace the two assertions about the carried and the already answered suggestion: `...f3` and `...f4`
  stay `rejected` on version -9500.
- On -9499, which has no suggestions yet, promote gives `nothing_approved`.
- "A version that comes from the code": insert a fresh suggestion `...f5` (`fca`) on -9499 as the owner,
  approve it, and expect it on -9498 with `raised_in_version` -9499.

### 3. Pass the pgTAP tests, then apply the migration locally

- Run `yarn test:pgtap`. It must pass before anything touches the working database.
- Write the backup exactly as the Protected section of `.adw/project.md` says
  (`<main checkout>/agents/deff02b5/before-migration.dump`) and check that the file is not empty.
- Run `supabase migration up`. From here the file is frozen; a correction is another new file.

### 4. Server: the error and its sentence

- `src/lib/learning/settings.ts`: add a pure, exported `undecidedText(count: number): string`. It gives
  "Decide the 1 remaining suggestion to promote." and "Decide the 2 remaining suggestions to promote."
- `src/lib/learning/proposals.ts`:
  - Add `suggestions_undecided` to `DecisionError`, and to `MESSAGES` with "Decide the remaining
    suggestions to promote." for the case that no count came back.
  - In `promoteApproved`, when the refusal is `suggestions_undecided` and `error.hint` is a whole number
    above zero, use `undecidedText(Number(error.hint))` as the message.
  - Update the comments: `promoteApproved` is refused while a suggestion is open; `raised_in_version`,
    `raisedInVersion` and `refreshProposals` say that only a script change in the code carries a
    suggestion. Keep the code that shows a carried one: an approval carried that way and then withdrawn
    is open with an older `raised_in_version`, and older rows have it too.
- `src/lib/actions/learning.ts`: say in the comment of `promoteApprovedAction` that it is refused while
  a suggestion is undecided.
- `tests/setup/fake-db.ts`: let the answer of a database function be `{ error, hint? }` and pass the
  hint on in the error.
- `src/lib/learning/proposals.test.ts`: `suggestions_undecided` with hint "2" gives the sentence with 2,
  with hint "1" the singular, and without a hint the general sentence.

### 5. Screen

In `src/components/ScriptReview.tsx`:

- Render `Promote` only when `open.length > 0 || waiting.length > 0`.
- In `Promote`, disable the button when `openCount > 0 || waiting.length === 0`. While `openCount > 0`
  show `undecidedText(openCount)` next to it as visible text, in a wrapping flex row so it fits at 375
  pixels, and tie it to the button with `aria-describedby`.
- In the dialog, remove the paragraph "undecided suggestions stay under To decide", which is no longer
  true, and disable the confirm button under the same condition.
- Add `suggestions_undecided` to the errors that mean the page is out of date. The dialog closes, the
  sentence is shown as the page message, and the refresh brings the new suggestion into view.
- In the empty "waiting" section show "Approve a suggestion first." only while there is something to
  decide; otherwise only "Nothing is waiting."

### 6. Unit tests of the screen

In `tests/script-review.test.ts` (let the `render` helper cope with a page without a dialog):

- Two open, two waiting: the button is disabled and "Decide the 2 remaining suggestions to promote." is
  on the page. One open: the singular.
- One open without wording (`needs_capzy`, no lines), one waiting: disabled.
- None open, two waiting: enabled, no such line.
- None open, none waiting: no Promote button and no dialog.
- Some open, none waiting: disabled, with the line.
- Change the test of the dialog: the lines in script order, and no sentence about undecided suggestions.

### 7. Database tests

In `tests/learning.test.ts`:

- "promote puts two approved suggestions into one version": with the third still open, promote is
  refused (`suggestions_undecided`, the sentence with 1), there is no new version, and the third is still
  open on the old one. Reject it; then promote works. Replace the assertions on the carried suggestion:
  it is rejected, stays on the old version, and `openProposalsCount` is 0. Rename the test.
- "an approval withdrawn before the promotion": after the withdrawal promote is refused. Reject the
  suggestion, promote, and expect only the other one in the version. Rename the test.
- New: a suggestion created during the decision blocks promotion. Raise and approve one, read
  `shownOn(line)`, raise a second through analysed calls, and promote with the earlier list: refused with a
  count of 1. Decide the second; then promote works.

In `tests/audit/r2-learning-loop.test.ts`, section (d):

- "an approval and a promotion at the same instant": the promotion is now refused in either order, with
  `suggestions_undecided` or `approvals_changed`. There is no new version and both approvals wait. The
  next promotion takes both, once. Update the name.
- New, 3 rounds: a new suggestion (inserted by the app's role, with the columns the test in section (c)
  uses) and a promotion at the same instant. Either the suggestion is saved and the promotion is refused
  with `suggestions_undecided`, or the version is made and the insert is refused with `script_changed`.
  Never both, and never an open suggestion on a replaced version.
- New, 3 rounds: a withdrawal and a promotion at the same instant. Exactly one succeeds; the other gets
  `suggestions_undecided` or `already_promoted`.
- Leave "two leads approve two DIFFERENT suggestions, then both promote" as it is: it proves that two
  promotions at once make one version. Leave sections (e) and (e2) too: they prove the carry-over that stays.

### 8. Documentation

- `README.md`, "Learns from calls": promotion needs every suggestion approved or rejected; one that
  appears or is withdrawn in the meantime blocks it. Remove the sentence about undecided ones staying open.
- `README.md`, the "Learning" row of the decisions table: "once every suggestion is decided". The
  "Two promotions at once" row: add that the check for undecided suggestions is under the same lock.
- `docs/ci.md`: no change; its description of who may write a decision still holds.

### 9. Browser evidence for the review phase

There is no E2E suite, so the rendered states are proven by the unit tests in step 6. The reviewer opens
`/script` as a sales lead at 1920x1080 and 375x667 and only looks:

- With suggestions under "To decide": Promote is disabled, the line beside or below it shows the same
  number as the heading, and nothing overflows at 375 pixels.
- With both lists empty: no Promote button.
- Which state appears depends on the owner's real data. Never approve, reject, withdraw or promote to
  reach another one; the tests are the evidence for those.

### 10. Run the validation commands

- Run every command below, in order. All must pass.

## Test Coverage

- pgTAP (`approve_then_promote.test.sql`): promote refused with the count while anything is open,
  including a suggestion without wording and a withdrawn one; allowed once all are decided. Catches a
  later migration that drops the check.
- Database tests (`tests/learning.test.ts`): refused with one undecided, allowed after it is rejected,
  refused again after a withdrawal, blocked by a suggestion created during the decision.
- Audit tests (`r2-learning-loop.test.ts`): promotion racing an approval, a new suggestion and a
  withdrawal; two promotions at once make one version. Catches a check made outside the lock.
- Unit tests: the button's states and line (`script-review.test.ts`), and the error with its count
  turned into the same sentence (`proposals.test.ts`).

All but the existing test of two promotions at once fail against the present code.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

To see the bug first, write the new screen tests of step 6 before step 5 and run
`yarn vitest run --project unit tests/script-review.test.ts`: they fail, and pass after step 5.

- `yarn check:em-dash` - no em-dash character in any file.
- `yarn lint` - ESLint.
- `yarn format:check` - Prettier, this plan included.
- `yarn typecheck` - the new error code is handled wherever the type is used.
- `yarn test:unit` - the screen, the sentence and the error mapping.
- `SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SECRET_KEY=placeholder-not-a-key APP_PASSWORD=placeholder-not-a-password SESSION_SECRET=placeholder-session-secret-of-32-chars WEBHOOK_SECRET=placeholder-not-a-secret NEXT_TELEMETRY_DISABLED=1 yarn build` - the production build.
- `yarn test:pgtap` - all migrations on a scratch database, and the rules the database enforces.
- `yarn test:db` - the learning loop and the audit tests on the local database, after step 3.

## Notes

- No new library.
- `suggestions_undecided` comes before `nothing_approved`: with nothing approved and something open,
  the useful answer is to decide the rest.
- `approve_proposal`, the one-step approval, can still start a version while others are open. It must
  stay until the code on `main` no longer calls it (`docs/ci.md`: a migration keeps the old code working).
  No screen on `develop` reaches it. Removing it is a later migration.
- Between applying the migration and running the new code, the present code on `develop` shows the
  refusal as "The decision was NOT saved. suggestions_undecided". Nothing is written, so this is safe.
- Saved suggestions closed with "already answers this doubt" stay as they are, and `decidedLine` keeps
  wording them.
