# Patch: Document the Firms page speed and the release order of `list_pool`

## Metadata

adw_id: `a8393ef2`
review_change_request: `Issue #1: Task 11 (Documentation) is not implemented. README.md and docs/ci.md do not mention the Firms page timing, scripts/time-firms-page.ts or list_pool. The missing release note matters in operation: if the new code serves traffic before migration 20261228249600_list_pool_in_one_read.sql is in production, 'Number needed' stays hidden and a new list cannot be picked. Resolution: (1) README.md: one row beside the existing 'Speed' row with the targets, the measured result with 200 ms added to every request, the reason, and that 200 ms is a stand-in, not a production measurement; list scripts/time-firms-page.ts where scripts are listed. (2) docs/ci.md: one 'Release note:' paragraph on list_pool. develop has since changed both files (#17), so keep the edits small and check that the branch still merges. Run yarn format:check and yarn check:em-dash afterwards. Severity: blocker`

## Issue Summary

**Original Spec:** specs/issue-14-adw-a8393ef2-sdlc_planner-speed-up-number-needed.md
**Issue:** Task 11 of the spec was left out: no document states the Firms page timing, the timing script or the release order of the new database function.
**Solution:** Bring the branch up to date with its base, then add one table row and one command to `README.md` and one paragraph to `docs/ci.md`. No code changes.

What was found while planning:

- The branch merges with `origin/develop` (`63983c8`) without conflicts today. It would not after this edit alone: #17 widened every row of the requirements table, so a row added next to "Speed" on the old table conflicts (tried on copies of the files). The base branch therefore goes in first.
- #17 adds no migration, so `20261228249600` stays the highest number.
- The figures come from the recorded run of `scripts/time-firms-page.ts --delay 200`: rows 1.07 s and 0.85 s; "Number needed" 0.32 s and 0.38 s, before 15.08 s and 25.57 s.

## Files to Modify

Use these files to implement the patch:

- `README.md`
- `docs/ci.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Merge the base branch

- With a clean working tree (commit this plan first if it is not committed): `git fetch origin develop && git merge --no-edit origin/develop`.
- Expected: no conflict. If there is one, run `git merge --abort`, stop and report it.

### Step 2: Edit `README.md`

- In the table under "Requirements and whether the system meets them", add this row directly below the row `Speed | First full search of a city`:

  ```md
  | Speed | The Firms page opens without a long wait | Yes, measured locally | Targets: rows under 1.5 s, "Number needed" under 2 s. With 200 ms added to every request (a stand-in, not a production measurement), two cities: rows 1.1 s and 0.9 s; "Number needed" 0.3 s and 0.4 s, before 15 s and 26 s. The pool is one read instead of one per 100 firms. |
  ```

- Under "Automated tests", directly after the code block that ends with `yarn test:audit`, add:

  ````md
  How long the reads of the Firms page take, on the local database, with 200 ms added to every
  request. It fails when a target is missed:

  ```bash
  yarn tsx --env-file=.env.development scripts/time-firms-page.ts --delay 200
  ```
  ````

- Run `yarn prettier --write README.md` to align the row. Change nothing else in the file.

### Step 3: Edit `docs/ci.md`

- Add this paragraph, with an empty line on each side, directly before the paragraph that starts with "Release note: transcripts are analysed by a job runner" (that one is followed by its own numbered steps):

  ```md
  Release note: the Firms page and the picking of a list read a city's firms through the database function `list_pool` (migration `20261228249600_list_pool_in_one_read.sql`). It must be in production before the new code serves traffic. Until then "Number needed" stays hidden and a new list cannot be picked; the saved list still shows.
  ```

### Step 4: Check the size of the change and the merge

- `git diff --stat` lists only `README.md` and `docs/ci.md`, and `git diff` shows only the added lines.
- After the commit, `git fetch origin develop && git merge-tree --write-tree HEAD origin/develop` exits with 0 (no conflict).

## Validation

Execute every command to validate the patch is complete with zero regressions. Step 1 brings in the code of #17, so the whole gate runs, not only the two document checks.

1. `yarn check:em-dash && yarn lint && yarn format:check && yarn typecheck && yarn test:unit`
2. `SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SECRET_KEY=placeholder-not-a-key APP_PASSWORD=placeholder-not-a-password SESSION_SECRET=placeholder-session-secret-of-32-chars WEBHOOK_SECRET=placeholder-not-a-secret NEXT_TELEMETRY_DISABLED=1 yarn build`
3. `yarn test:pgtap`: the branch changes `supabase/`.
4. `yarn test:db`: the Firms page tests together with the code of #17.
5. `grep -n "time-firms-page" README.md && grep -n "list_pool" docs/ci.md`: both are found.

## Patch Scope

**Lines of code to change:** about 10 lines of documentation, no code
**Risk level:** low
**Testing required:** the format and em-dash checks for the edits; the standard gate because the base branch is merged in
