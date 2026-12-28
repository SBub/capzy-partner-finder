# Patch: Put the calls of the checks test on a script line of their own

## Metadata

adw_id: `5265cf39`
review_change_request: ``Issue #1: The spec says test rows live on script lines of their own, 'so the owner's running sweeper never picks up test rows'. That does not hold. In src/lib/checks/checks.test.ts (block 'the two checks about calls, against the database') the helper `start` takes the highest script_version, which is the live version of line 'main', and `deliver` then stores a transcript through receive_transcript that is never analysed. The purge keeps rows younger than 20 minutes, so each `yarn test:db` leaves one 'received' transcript on 'main'. I found three such rows in the shared local database (event ids test-checks-..., actor 'TEST Person A', script version 2), and four rows were waiting after my own test run. The test is older than this branch, but the sweeper that makes it harmful is new. With `yarn worker:dev` running, the sweep of 'main' would send these made-up rows to the paid model, and save_analysis would count them in the evidence for suggestions on the owner's live script version. Even with no worker running, the new signal gives a false alarm: /checks showed 'Oldest waiting background work: 13 minutes (limit 5 minutes)' in red, caused only by these rows. Resolution: Change src/lib/checks/checks.test.ts so that its calls use a made-up script version below zero on a line of its own. Create it with ownerInsert('script_version', ...) from tests/setup/owner.ts, as makeLine() does in tests/background-work.db.test.ts, and pass that version as p_script_version in `start` instead of the highest version. Keep every existing assertion. Then check the other database tests for transcripts stored on line 'main', and confirm that a `yarn test:db` run adds no TEST row to due_work('main'). Rows left by earlier runs are removed by `yarn test:purge --older-than 20`; do not delete them by hand. Severity: blocker``

## Issue Summary

**Original Spec:** specs/issue-10-adw-5265cf39-sdlc_planner-outbox-worker-sweeper.md
**Issue:** The calls in the last block of `src/lib/checks/checks.test.ts` use the live script version, so every `yarn test:db` leaves a waiting made-up transcript on line `main`. The sweeper would send it to the paid model, and `/checks` shows a false alarm.
**Solution:** The block creates one made-up script version below zero on a line of its own and starts its calls with it. Only this test file changes.

What was found while planning:

- All made-up transcripts on `main` in the local database (4, all `received`) have a `test-checks-` event id. The 510 made-up transcripts from the other tests are on lines of their own.
- `tests/learning.test.ts`, `tests/background-work.db.test.ts` and `tests/audit/r2-learning-loop.test.ts` store transcripts on lines of their own. `tests/workflow.test.ts` starts calls on the live version, but its one delivery is rejected (`recording_refused`), so nothing is stored. No other test file needs a change.
- The database enforces that a version is above zero exactly when its line is `main` (`script_version_line_sign`), and the purge already removes versions below zero.

## Files to Modify

Use these files to implement the patch:

- `src/lib/checks/checks.test.ts`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Create a made-up script line for the block

- Add `import { randomInt, randomUUID } from "node:crypto";` and `import { SCRIPT_V1 } from "../playbook";`. `ownerInsert` is already imported.
- In `describe("the two checks about calls, against the database")`, add next to `eventId`:

  ```ts
  // A script line of its own, below zero: on the live line the sweeper would pick the transcript up.
  const scriptVersion = -randomInt(1_000_000, 2_000_000_000);
  ```

- At the start of that block's `beforeAll`, before the firms are made:

  ```ts
  ownerInsert("script_version", {
    version: scriptVersion,
    line: `test-${randomUUID().slice(0, 8)}`,
    content: SCRIPT_V1,
    change_summary: "TEST line",
    approved_by: "TEST",
  });
  ```

- Add no clean-up: a script version is permanent, and the purge removes it with its calls.

### Step 2: Start the calls with that version

- In `start`, remove the query for the highest `script_version` and pass `p_script_version: scriptVersion`.
- Change no assertion and nothing else in the file.

### Step 3: Confirm that a test run leaves nothing on the live line

- Run the Validation commands in order. The query after `yarn test:db` must return `0 | 0`.
- If it does not, find the test by the event id of the row and give its calls a line of their own in the same way.
- Remove the rows of earlier runs only with `yarn test:purge --older-than 20`, never by hand. Rows younger than 20 minutes stay until a later purge.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `yarn check:em-dash && yarn lint && yarn format:check && yarn typecheck && yarn test:unit`
2. `SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SECRET_KEY=placeholder-not-a-key APP_PASSWORD=placeholder-not-a-password SESSION_SECRET=placeholder-session-secret-of-32-chars WEBHOOK_SECRET=placeholder-not-a-secret NEXT_TELEMETRY_DISABLED=1 yarn build`
3. The full database run, then a read-only count of the made-up transcripts it left on `main`: waiting in `due_work('main')`, and stored in any status. Run it as one command, so that the start time is kept. Expected: all tests pass, then `0 | 0`.

   ```sh
   START=$(date -u +%Y-%m-%dT%H:%M:%SZ); yarn test:db; docker exec supabase_db_app psql -U postgres -X -At -F ' | ' -c "
   with made_up as (
     select t.call_id from call_transcript t
       join sales_call c on c.id = t.call_id
       join firm f on f.id = c.firm_id
       join script_version v on v.version = c.script_version
      where v.line = 'main' and t.received_at >= '$START'
        and (f.company_number ~ '^(TEST|ZZAUDIT|ZZPGTAP)'
          or (f.company_number is null and f.name ~ '^(TEST |Zz Made-Up |Audit Test )'))
   )
   select (select count(*) from due_work('main', null, 3, 10000) w join made_up m on m.call_id = w.ref),
          (select count(*) from made_up)"
   ```

4. `yarn test:purge --older-than 20`: removes the rows of earlier runs and reports the real rows as unchanged.

`yarn test:pgtap` is not needed: nothing under `supabase/` changes.

## Patch Scope

**Lines of code to change:** about 25, in one test file
**Risk level:** low
**Testing required:** the full database suite, with the count of made-up transcripts on `main` after it; the standard checks and the build
