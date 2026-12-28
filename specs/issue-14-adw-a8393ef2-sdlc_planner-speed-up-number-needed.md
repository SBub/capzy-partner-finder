# Bug: Firms page: "Number needed" takes 17 to 24 seconds and blocks switching city

## Metadata

issue_number: `14`
adw_id: `a8393ef2`
issue_json: `{"number":14,"title":"Firms page: the \"Number needed\" section takes 17 to 24 seconds and blocks switching city"}` (title only; the full body is in issue 14, and every requirement of it is restated below)

## Bug Description

Measured on production after release 0.2.0 (the code is older than that release):

- The Firms page sends its 20 rows after about 5 seconds. The response then stays open for another 17 to 24 seconds, until "Number needed" arrives. Full page: 21.5 s for the default city, 28.3 s for the second one.
- Choosing the other city shows its name at once, but the list stays on the old city, dimmed, for about 29 seconds.
- Every other page completes in 1.2 to 2.8 seconds.

Expected:

- The 20 rows in under 1.5 s and "Number needed" in under 2 s, on production data (2,478 firms, 21,533 facts).
- The list of the new city shows as soon as its rows are ready. It never waits for "Number needed".
- The same firms in the same order, in both sections, for both cities. No home addresses, no dates of birth, no phone or email links.

## Problem Statement

1. "Number needed" reads a whole city pool in 68 requests (884 firms) or 117 requests (1,594 firms), each waiting for the one before.
2. The rows wait for about 14 requests in a row.
3. A city change keeps the old list on screen until "Number needed" of the new city has arrived.

## Solution Statement

1. **One request for the pool.** A new read-only database function, `list_pool`, returns what the list rules read about every firm of a city. `loadCandidates` calls it. The rules stay in TypeScript, unchanged, so the order cannot change.
2. **Fewer waits before the rows.** One loader for the page runs independent reads side by side: 5 rounds for the default city, 4 when the address names the city.
3. **A boundary per city.** The `Suspense` around "Number needed" gets the city as its `key`. A new city then gets a new boundary, which may show its (empty) fallback while the rows are already visible.

No new index: the profile below shows that the existing ones serve the query.

## Steps to Reproduce

The database is fast locally because it is on the same machine. The bug appears when each request is given the distance it has in production.

1. Run the page's reads against the local database with 200 ms added to every request (Task 1 adds the script).
2. "Number needed" takes 15.8 s and 25.4 s for the two cities. The rows take 3.3 s and 2.8 s.
3. For the city switch, on production: open `/`, pick the other saved city in the City box, and see the old rows stay dimmed until the section arrives.

## Root Cause Analysis

Profiled on 28 Dec 2026 on the local database (21,310 current facts), read only.

**The queries are fast; there are too many of them, one after another.** `loadCandidates` (`src/lib/pick/index.ts:96`) splits the pool into chunks of 100 firms and awaits every request in turn: firms, facts, statuses, groups, offices, and links twice.

| Measured                              | City with 884 firms | City with 1,594 firms |
| ------------------------------------- | ------------------- | --------------------- |
| Requests of `numberNeeded`            | 68                  | 117                   |
| Requests in flight at once, at most   | 1                   | 1                     |
| Data read                             | 4.5 MB              | 6.8 MB                |
| Time, local, nothing added            | 0.3 s               | 0.5 s                 |
| Time, local, 200 ms added per request | 15.8 s              | 25.4 s                |
| Time of the rules in memory           | 13 ms               | 16 ms                 |
| Firms in the result                   | 12                  | 2                     |

- One chunk of facts takes 5 ms in `explain analyze`.
- The delayed run lands close to production's 17 to 24 s. So a production request costs roughly 200 to 250 ms. This is inferred from the totals; it was not measured on production.
- Every fact is read with all columns (quotes, addresses of sources), although the rules use only `key`, `status` and `value`.
- On a new server instance `ensureSeed` adds 6 more requests in a row before the first one of the pool.

**The replacement query**, run with `explain (analyze, buffers)` for the bigger city: 288 ms, 2.0 MB of JSON, one request. Facts are found through `fact_current_idx (firm_id, key)`, offices through `firm_office_firm_id_address_key_key`. `firm_link` (117 rows) and `group_member` (40 rows) are scanned, which is cheaper than an index at that size.

**The rows** wait for `getCities` (1), then `getFirmList` (group, members, `is_demo`, seven reads together: 4), then `simulationProgress` (9 in a row, for a sales lead): 14 rounds. The `is_demo` read is not needed: `currentGroup` only returns groups with `is_demo = false`.

**The city switch.** `CityCombobox` navigates inside a transition. Next.js keeps the page's state when only the search parameters change (`node_modules/next/dist/client/components/layout-router.js:364`), so the `Suspense` around `NumberNeededSection` is the same boundary for both cities. React does not put the fallback back into a boundary that is already showing content during a transition: it keeps the whole old screen until the new content is ready. The rows were ready; the section held them.

## Relevant Files

Use these files to fix the bug:

- `README.md`: product decisions; the "Speed" rows of the table get one line.
- `docs/ci.md`: how migrations are written, applied and released.
- `src/app/(app)/page.tsx`: the Firms page; uses the new loader and the new slot.
- `src/lib/pick/index.ts`: `loadCandidates`, `numberNeeded`, `currentListRules`, `currentGroup`.
- `src/lib/pick/rules.ts`: the rules (not changed) and `Candidate`; gets the list of fact keys they read.
- `src/lib/pick/practice.ts`: `peopleKeys`, which reads facts of a candidate (type only).
- `src/lib/pick/data.ts`: `allRows`, `chunks`, `loadFirms`, `loadCurrentFacts`. Unchanged; other code uses them.
- `src/lib/playbook/index.ts`: `ensureSeed`, 4 upserts in a row.
- `src/lib/queries/firms.ts`: `getCities`, `getFirmList`.
- `src/lib/learning/group.ts`: `simulationProgress`, 9 reads in a row.
- `src/components/NumberNeeded.tsx`, `src/components/FirmTable.tsx`, `src/components/FirmsToolbar.tsx`: read them to understand the switch; no change.
- `supabase/migrations/20261228238500_new_objects_closed_by_default.sql`: new functions start closed.
- `supabase/tests/access.test.sql`: checks the grants of every function, the new one included.
- `src/lib/pick/pick.db.test.ts`, `src/lib/pick/test-db.ts`: made-up firms for database tests.
- `src/lib/queries/firms.test.ts`, `src/lib/learning/group.test.ts`, `src/lib/playbook/seed.test.ts`: existing unit tests of the changed readers. They must pass unchanged.
- `tests/audit/r2-every-real-list.test.ts`: the pattern for tests on real lists (found by asking the database, skipped by name when there are none, no place named).
- `tests/audit/l-outside-services-down.test.ts`: reads the source of `page.tsx`; the page must still contain no outside call.

### New Files

- `supabase/migrations/20261228249600_list_pool_in_one_read.sql`: the function. Take the number again before writing: highest prefix on `origin/develop` plus 100.
- `supabase/tests/list_pool.test.sql`: pgTAP test of the function.
- `src/lib/queries/firms-page.ts`: the loader of the Firms page.
- `src/app/(app)/number-needed-slot.tsx`: the section with its own boundary per city.
- `tests/setup/pool-by-many-requests.ts`: the old pool reader, kept only as the reference to compare with.
- `tests/setup/request-rounds.ts`: counts requests and rounds of requests in a test.
- `tests/firms-page-speed.db.test.ts`: same result before and after, and the number of requests.
- `scripts/time-firms-page.ts`: the timing report.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### Task 1: Write the timing script and record the "before" numbers

- Create `scripts/time-firms-page.ts`, run as `yarn tsx --env-file=.env.development scripts/time-firms-page.ts [--delay 200]`.
- Refuse to run unless `SUPABASE_URL` is `127.0.0.1` or `localhost`. It only reads.
- Wrap `globalThis.fetch` so that each request waits `--delay` ms first (default 200, the distance seen in production) and is counted.
- For each saved city that has a real list, print: ms and requests until the rows are ready (as a sales lead), and ms and requests of "Number needed". Print "city 1", "city 2", never a name.
- Keep the whole run at about a minute or less. Run the slow "before" measurement once per city, both cities at the same time (they mostly wait). Run each "after" measurement three times, one after another, and print the median.
- Run it now with `--delay 200` and `--delay 0`, on the unchanged code, and keep the output for the pull request.

### Task 2: Keep the old reader as the reference

- Copy the current body of `loadCandidates` to `tests/setup/pool-by-many-requests.ts` as `loadCandidatesByManyRequests(cityKey)`, importing `allRows`, `chunks`, `loadFirms`, `loadCurrentFacts` and `listFlags`. Change nothing in it.
- State in its header that it exists only for the comparison test and the timing script, and that the app never imports it.

### Task 3: Add the database function

- New migration, one function: `list_pool(p_city_key text, p_fact_keys text[]) returns jsonb`, `language sql stable`, `set search_path = public, pg_temp`. It runs with the caller's rights (no `security definer`): it only reads tables the app's role can already read.
- It returns one object:
  - `firms`: an array ordered by firm id. Each item has the seven columns of `FirmRow`, `status` (`new` when there is no row), `in_earlier_group` (a member of a group with `is_demo = false`), `facts` (an object by key, each with `key`, `status`, `value`; only `p_fact_keys`, not superseded, not removed), `address_keys` (ordered by office id), `same_as` and `possible_same_as` (the other firm of a `same` or `possible` link, from either side).
  - `partners`: `company_number`, `website_domain` of `existing_partner`.
  - `blocked`: `company_number`, `google_place_id`, `website_domain` of `do_not_contact`.
  - Every array is `[]` when empty, never null.
- One JSON value is returned on purpose: a row set would be cut at the 1,000 rows the API allows.
- Revoke from `public, anon, authenticated`; grant execute to `service_role`.
- Begin the file with a comment in plain words: what it replaces and the measured numbers.
- No table, column, index or existing function is changed.

### Task 4: Test the function with pgTAP, then apply it locally

- `supabase/tests/list_pool.test.sql`, made-up rows only (`ZZPGTAP...`), rolled back. Check that:
  - only firms of the asked city come back, in id order, and an unknown city gives three empty arrays;
  - a superseded fact, a removed fact and a fact whose key was not asked for are left out;
  - a firm in an example (demo) group is not "in an earlier group", and one in a real group is;
  - a link counts from both sides, and a link with state `different` from neither;
  - a firm without a status row is `new`;
  - no item carries a quote or a source address.
- Run `yarn test:pgtap`. It must pass before the next step.
- Create `<main checkout>/agents/a8393ef2/` if it is missing and write the backup: `docker exec supabase_db_app pg_dump -U postgres -d postgres -Fc > <main checkout>/agents/a8393ef2/before-migration.dump`. Check that the file is not empty.
- Apply with `supabase migration up`. The file is frozen from then on.

### Task 5: Read the pool with one request

- In `src/lib/pick/rules.ts` export `LIST_FACT_KEYS`, the keys the rules read: `chStatus`, `chSicCodes`, `chIncorporatedOn`, `chOfficers`, `chOwners`, `sharedOffice`, `estClients`, `estClientsInSectors`, `webIsPractice`, `webSectors`, `webBody`, `webFinanceOffer`, `webNationalChain`, `webLenderOrBroker`, `webPhone`, `callable`. Search the file and `practice.ts` once more for others.
- Type the facts of a `Candidate` as `Pick<FactRow, "key" | "status" | "value">` (one exported type), also in `found` and `peopleKeys`. The compiler then refuses a rule that reads a quote the pool no longer carries.
- Replace the body of `loadCandidates` with one `db().rpc("list_pool", ...)` and the mapping to `Candidate`. Keep `listFlags` as it is. `pickGroupWith` and `scripts/pick.ts` use the same reader, so the list and "Number needed" can never read different pools.
- In `numberNeeded`, read the rules and the pool side by side with `Promise.all`.
- Remove imports that are no longer used.

### Task 6: Seed in fewer rounds

- In `ensureSeed` (`src/lib/playbook/index.ts`) write the four list rules versions with one `upsert` of four rows (same `onConflict: "version"`, `ignoreDuplicates: true`).
- Run it side by side with the script part (`seed_starting_script`, then `correctStartingScript`). The two do not depend on each other. Set `seeded` only after both succeed.
- `src/lib/playbook/seed.test.ts` must pass unchanged.

### Task 7: Fewer rounds before the rows

- `getFirmList(cityKey, group?)`: accept a group already read, and drop the `is_demo` read. `isDemo` is `false`, with a comment that `currentGroup` returns only real groups.
- `simulationProgress(groupId, deps)`: accept the known members of the list as an optional field. Without them, read the group and its members side by side; an unknown group still gives `null`. Then run these side by side: calls followed by transcripts, `suggestionCheckWaiting`, `openProposalsCount`, `runInProgress`. The returned object stays the same.
- `src/lib/queries/firms-page.ts` exports `loadFirmsPage(asked, { simulation })`, which returns `cities`, `cityKey`, `run`, `list`, `readError` and `simulation`:
  - when a city is asked for, `getCities` runs beside the other reads; otherwise it runs first;
  - `getSearchRun` and `currentGroup` start together; when the group is known, `getFirmList` and (only when `simulation` is true) `simulationProgress` start together;
  - errors behave as today: a failed `getCities` is thrown, a failed run or list fills `readError`, a failed simulation read gives `null` and the list still shows.
- In `page.tsx`, `CityList` calls the loader. Everything it renders stays as it is. A person who is not a sales lead still causes no simulation read.

### Task 8: Give "Number needed" its own boundary per city

- Create `src/app/(app)/number-needed-slot.tsx`. `NumberNeededSlot({ cityKey, cityLabel })` returns `<Suspense key={cityKey} fallback={null}>` around the async section, moved there from `page.tsx`. A comment says why the key is there.
- The section still shows nothing when the read fails, but writes the error message to the server log, so that a missing function is not invisible.
- `page.tsx` renders the slot in the same place, still only for a list that is not an example.

### Task 9: Tests

- `tests/setup/request-rounds.ts`: wraps `fetch` for the length of a callback. It holds requests back for 100 ms and releases them together. It returns the number of requests and the number of releases (rounds). It restores `fetch` afterwards, also after an error.
- `tests/firms-page-speed.db.test.ts`:
  - On made-up firms (`testWorld`), including two companies of one practice, a possible duplicate, a contacted firm and a firm with the saved decision "no number": `loadCandidates` equals the reference reader, with the reference's facts cut down to `LIST_FACT_KEYS` and to the three fields.
  - `numberNeeded` makes at most 2 requests once the seed is done (the old code makes 10 or more even for a handful of firms).
  - `loadFirmsPage` for the default city, as a sales lead, needs at most 6 rounds (planned: 5; before: 14). One spare round keeps a busy machine from failing the test.
  - On every real list, found by asking the database and never named: the result of `numberNeeded(city, 200)` is identical to the one from the reference reader, field by field and in order; the verdict of `checkAll` is the same for every firm; the rows of `loadFirmsPage` are the members of the saved group in order of position. Skipped by name when the database has no real list, as in CI.
  - The result of `numberNeeded` has only the keys `firmId`, `name`, `estimate`, `sizeLabel`, `reason`: nothing that could hold a phone number, an address or a date of birth.
- `tests/number-needed.test.ts` (unit): `NumberNeededSlot` for two cities returns `Suspense` elements with different keys, and for the same city the same key. This is the regression test of the city switch.
- `src/lib/learning/group.test.ts`: one more case, the same progress when the members are passed in.

### Task 10: Record the "after" numbers

- Point the script at `loadFirmsPage` and `numberNeeded`. For "Number needed" it measures the reference reader as "before" and the new one as "after" in the same run. For the rows it prints the figures recorded in Task 1 as "before", labelled as recorded.
- It exits with an error when an "after" number at `--delay 200` misses its target: rows under 1.5 s, "Number needed" under 2 s.
- Put both tables (delay 0 and delay 200), the request counts and the `explain analyze` finding in the pull request text. Say that the 200 ms is a stand-in for the distance in production, not a production measurement.

### Task 11: Documentation

- `README.md`: one row under "Speed" for the Firms page, with the target, the measured result and the reason (one read of the pool instead of one per 100 firms), and the new script where scripts are listed.
- `docs/ci.md`: one release note. The function must be in production before the new code serves traffic; until then "Number needed" stays hidden and a new list cannot be picked, while the saved list still shows.

### Task 12: Browser evidence for the review phase

There is no E2E suite. The review opens these at 1920x1080 (the screens are built for a desktop browser) and once at 375x667:

- `/` signed in as a sales lead: 20 rows, the simulation controls in the toolbar, "Number needed" with its count below the list.
- The same page after picking the other saved city from the City box (a saved city only; nothing is typed and no search is started): the new city's rows, its caption, its own "Number needed" count, and nothing left of the first city.
- `/?city=` with a saved city, opened directly: the same content.

The local database is too near to show the old delay, so the screenshots prove the content. The speed is proven by the script and the switch by the unit test.

### Task 13: Run the validation commands

- Run everything below. Fix the cause of any failure; never weaken a test.

## Test Coverage

- **Database, `tests/firms-page-speed.db.test.ts`**: at most 2 requests for "Number needed" and at most 6 rounds for the rows. Fails on the old code, and fails again if someone returns to reading per firm or in a row. The comparison with the old reader catches any change of the firms or their order.
- **Unit, `tests/number-needed.test.ts`**: the boundary is keyed by the city. Fails without the key, which is what made the switch wait.
- **pgTAP, `supabase/tests/list_pool.test.sql`**: the function leaves out what it must leave out (old and removed facts, example groups, links a person called different).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

The bug, before and after (before: on the unchanged code in Task 1):

- `yarn tsx --env-file=.env.development scripts/time-firms-page.ts --delay 200`: production-like distance; the targets are checked.
- `yarn tsx --env-file=.env.development scripts/time-firms-page.ts --delay 0`: plain local timings.

The gate. The first five do not depend on each other and may run at the same time; the rest run one after another, because they share the database or the machine:

- `yarn check:em-dash`: no em-dash in any file.
- `yarn lint`: ESLint.
- `yarn format:check`: Prettier, this plan included.
- `yarn typecheck`: the narrower fact type is used correctly everywhere.
- `yarn test:unit`: unit tests.
- `SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SECRET_KEY=placeholder-not-a-key APP_PASSWORD=placeholder-not-a-password SESSION_SECRET=placeholder-session-secret-of-32-chars WEBHOOK_SECRET=placeholder-not-a-secret NEXT_TELEMETRY_DISABLED=1 yarn build`: the production build.
- `yarn test:pgtap`: all migrations on a scratch database, then the database rules.
- `yarn test:db`: database and audit tests, the comparison on the real lists included.

## Notes

- **The distance itself is worth a look by the owner.** 200 to 250 ms per request suggests that the app's functions and the database run in different regions. If so, putting them in the same region (Vercel project settings, Functions, Region) would speed up every page. It is a production setting, so this plan does not touch or assume it. The fix meets the targets without it.
- Expected at 200 ms per request: rows about 1.0 to 1.3 s (5 rounds), "Number needed" about 0.6 to 1.2 s (1 to 3 rounds plus 0.3 s in the database). These are estimates; Task 10 replaces them with measurements. The 2 MB answer also has to travel, which the added delay does not imitate.
- Rejected: moving the rules into SQL (two copies of the rules, and the order could drift), only running the old chunks side by side (still over 100 requests per page view), and caching the result (a firm must leave the list by itself once a number is found).
- Officer names travel from the database to the server, as today, because the "same practice" rule needs them. They are not in the result and never reach the browser.
- No new library.
