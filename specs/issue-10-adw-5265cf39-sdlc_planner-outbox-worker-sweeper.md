# Feature: Background work: outbox, a durable worker and a sweeper

## Metadata

issue_number: `10`
adw_id: `5265cf39`
issue_json: `{"number":10,"title":"Background work: outbox, a durable worker and a sweeper for transcript analysis and suggestions"}` (title only; the full body is in issue 10, and every requirement of it is restated below)

## Feature Description

A stored transcript is always analysed, and a saved analysis always gets its suggestion check, without
anyone opening a page. The work owed is recorded in the database in the same transaction as its cause.
A job runner outside the request (Inngest) does the work in steps. A scheduled sweeper sends again
whatever is still waiting. The checks page shows how long the oldest item has waited.

"Run simulated calls" gets faster on the way: conversations are written several at a time, and the
analyses run side by side in the worker.

## User Story

As a sales lead
I want every call to be analysed and every repeated doubt to become a suggestion by itself
So that I can trust the Script page, and see at once when the background work is stuck

## Problem Statement

- `src/app/api/webhooks/transcript/route.ts` stores the transcript, answers, then analyses in
  `after()`. The host may freeze the function there. The row stays `received` until a person opens the
  call's page.
- `processPending` (`src/lib/learning/analyse.ts`) runs `refreshProposals` after `save_analysis` and
  swallows its error. The analysis can be saved with no suggestion check ever running.
- `simulateGroup` works on one firm after another, about 11 seconds each.

## Solution Statement

### The outbox is two places and one reading function

| Work owed                          | Where it is recorded                                               | Written in the same transaction as |
| ---------------------------------- | ------------------------------------------------------------------ | ---------------------------------- |
| Analyse this transcript            | the `call_transcript` row itself (`status`, `attempts`, the claim) | `receive_transcript`               |
| Check suggestions for this version | a new table `suggestion_check`                                     | `save_analysis`                    |

A second row for the transcript would be a second truth that can disagree with its status, so there is
none. "Explicit" comes from one database function, `due_work`, which lists everything that is owed now,
of both kinds, with the event id to send. The webhook, the worker and the sweeper all read it.

### The event id must change after an attempt

The issue asks for the sweeper to send "with the same event id, so the runner de-duplicates". Taken
literally that breaks the guarantee: the runner drops a repeated id for 24 hours, so a transcript whose
first run failed could not be picked up again until the next day. So the id is worked out by the
database from the state of the row:

- `analyse:<call id>:<requests>:<attempts>:<window>`
- `suggest:<check id>:<runs>:<window>`

`attempts` and `runs` go up with every claim, `requests` with every Retry by a person, and `window` is the
number of whole 15 minutes the row has waited. Sending again within a window, with nothing attempted in
between, gives the same id and is dropped. After an attempt, or after 15 silent minutes, the id is new.
A duplicate that gets through does no harm: the database claim lets one run work.

### Keeping the rules

- The existing claim stays. A finished analysis is refused by `claim_transcripts` and `save_analysis`.
- After 3 failures `due_work` stops listing the transcript. Retry calls a new function,
  `request_analysis`, which puts the row back to `received` with `attempts` 0. The request is thus saved
  first, and an event that gets lost is sent again by the sweeper.
- A check that is asked for while one is running must not be lost. `suggestion_check.requests` counts the
  askings; finishing closes the row only when the count is the one the run saw at its claim.
- Everything the sweeper reads is limited to one script line, `main` by default. Test rows live on lines
  of their own (versions below zero), so the owner's running sweeper never picks up test rows, and a test
  never touches a real row.
- Events carry ids and a version number only, never words from a call.

### Decision on the live update

Leave the polling and file a follow-up, as the issue allows. A push needs a browser database client, a
public key, a token signing secret, access rules on `realtime.messages`, and a scratch database for
pgTAP that has that schema (today it has none). That is more than a small change. The poll becomes a
plain read: it no longer starts any work.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `docs/ci.md`, `AGENTS.md`, `.adw/project.md`: conventions, and documentation to update.
- `src/lib/learning/analyse.ts`: `verifyAnalysis` stays; `processPending` and `analyseOne` become steps.
- `src/lib/learning/proposals.ts`: `refreshProposals` is split into steps and takes a script version.
- `src/lib/learning/webhook.ts`: the one place every transcript passes, simulated or not. It sends the
  event after "stored" and maps the new "same content" answer.
- `src/lib/learning/simulate.ts`, `src/lib/learning/group.ts`: the simulated call and the list run.
- `src/lib/learning/settings.ts`, `src/lib/learning/llm.ts`, `src/lib/learning/index.ts`: limits,
  `LearningDeps`, the file overview.
- `src/lib/actions/learning.ts`: `simulateCallAction`, `callLearningAction`, `retryAnalysisAction`,
  `simulateGroupStepAction`.
- `src/app/api/webhooks/transcript/route.ts`: loses `after()`.
- `src/proxy.ts`: the password gate; the runner's address must pass it.
- `src/components/CallScreen.tsx`, `src/components/SimulationControls.tsx`: Retry and the run loop.
- `src/app/(app)/checks/page.tsx`, `src/lib/checks/index.ts`, `src/app/(app)/how-we-chose/page.tsx`: the
  signal, and the text "Ten checks".
- `supabase/migrations/20261228220000_learning_from_calls.sql`,
  `20261228240300_analysis_checked_by_the_database.sql`,
  `20261228240500_transcript_deliveries_kept_only_when_decided.sql`,
  `20261228249000_records_written_only_through_functions.sql`,
  `20261228249400_promote_only_when_all_decided.sql`: the newest bodies of the functions that change, and
  how a function of `capzy_records` is replaced.
- `tests/setup/purge.sql`, `tests/helpers.ts`, `tests/audit/helpers.ts`, `vitest.config.ts`: test set-up.
- `tests/learning.test.ts`, `tests/audit/r2-learning-loop.test.ts`, `src/lib/learning/analyse.test.ts`,
  `src/lib/learning/proposals.test.ts`, `src/lib/learning/webhook.test.ts`,
  `src/lib/learning/simulate.test.ts`, `src/lib/learning/group.test.ts`,
  `src/app/api/webhooks/transcript/route.test.ts`, `tests/lead-only-actions.test.ts`,
  `tests/call-screen.test.ts`, `tests/proxy.test.ts`, `src/lib/checks/all-checks.test.ts`,
  `src/lib/checks/checks.test.ts`, `tests/audit/n-database-access.test.ts`,
  `supabase/tests/access.test.sql`: existing tests that change.
- `.env.example`, `.github/workflows/ci.yml`, `package.json`: settings, placeholders, dependency, script.
- `node_modules/next/dist/docs/`: read the route handler guide before writing the new route.

### New Files

- `supabase/migrations/20261228249500_background_work_outbox.sql`
- `supabase/tests/background_work.test.sql`
- `src/lib/background/client.ts`: the runner's client.
- `src/lib/background/due.ts`: reads `due_work`, sends the events, reads the age.
- `src/lib/background/sweep.ts`: one sweep, independent of the runner.
- `src/lib/background/functions.ts`: the three runner functions, thin.
- `src/lib/background/due.test.ts`, `src/lib/background/functions.test.ts`: unit tests.
- `src/app/api/inngest/route.ts`: the address the runner calls.
- `src/components/BackgroundWork.tsx`: the line with the number on the checks page.
- `scripts/worker-dev.sh`: starts the runner's dev server in Docker.
- `tests/setup/run-now.ts`: runs the worker's steps in the test process.
- `tests/background-work.db.test.ts`: the guarantees against the database.

## Implementation Plan

### Phase 1: Foundation

The migration with its pgTAP tests, the dependency, the client and the test guard that keeps every test
away from any runner, local or hosted.

### Phase 2: Core Implementation

The analysis and the suggestion check as steps that know nothing of the runner, then the sending, the
sweep, the three functions and the route.

### Phase 3: Integration

Webhook, call page, Retry, the list simulation, the checks page, then documentation and settings.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the migration

`supabase/migrations/20261228249500_background_work_outbox.sql`. First confirm that `20261228249400` is
still the highest number on `origin/develop`; otherwise take the highest plus 100. Open with a comment in
the style of the neighbouring files. Take and give back the role `capzy_records` as
`20261228249400_promote_only_when_all_decided.sql` does.

- `call_transcript` gets, with no update of existing rows:
  - `content_hash text`, with a unique index where it is not null;
  - `requests int not null default 0`;
  - `waiting_since timestamptz`, null meaning `received_at`.
- New table `suggestion_check`: `id uuid` primary key; `script_version int not null references
script_version (version) on delete cascade` (without the cascade `reset_simulation` could no longer
  remove a version); `requests int not null default 1`; `runs int not null default 0`; `waiting_since` and
  `last_requested_at`, both `timestamptz not null default now()`; `claimed_until`, `last_error`, `done_at`.
  A unique index on `(script_version) where done_at is null`. Row-level security on, no policy. The app's
  role gets SELECT only; `capzy_records` gets insert, update and delete.
- `receive_transcript`, replaced: the hash is
  `encode(sha256(convert_to(p_call_id::text || ':' || p_lines::text, 'UTF8')), 'hex')`. The call id is part
  of it because two different simulated calls can contain the same words, and both are right. After the
  recording checks and before `call_already_has_transcript`, when the call's transcript has this hash:
  keep the delivery as `rejected` with reason `same_content` (the check on `outcome` allows no other
  value) and answer `{"status": "duplicate", "first_outcome": "stored", "reason": "same_content"}`. The
  row lock on the call already makes two deliveries wait for each other.
- `save_analysis`, replaced: the body as it is, then in the same transaction
  `insert into suggestion_check (script_version) ... on conflict (script_version) where done_at is null do
update set requests = suggestion_check.requests + 1, last_requested_at = now()`. Also when there are no
  doubts, because the number of analysed calls on an open suggestion changes too.
- New functions, all with a pinned `search_path`, closed to `public`, `anon` and `authenticated`, open to
  `service_role` and the migration user. Those that write are `security definer` and owned by
  `capzy_records`:
  - `due_work(p_line text default 'main', p_ref uuid default null, p_max_attempts int default 3, p_limit
int default 100)`: returns `kind`, `ref`, `script_version`, `event_id`, `waiting_since`, oldest first.
    Transcripts: text still stored, `received` or `failed`, no live claim, `attempts < p_max_attempts`.
    Checks: not done, no live claim. With `p_ref` the line is ignored: a call id gives that call's
    transcript and the open check of its script version, a check id gives that check.
  - `background_work_age(p_line text default 'main', p_max_attempts int default 3)`: one `jsonb` with
    `waiting`, `oldest_seconds` (null when nothing waits), `oldest_kind` and `set_aside`. Claimed rows
    count as waiting: work that has started and not finished is not done. A transcript that is set aside
    (`failed`, no attempts left) is counted only in `set_aside`.
  - `request_analysis(p_call_id uuid) returns boolean`: only for `failed` with text stored and no live
    claim: `status = 'received'`, `status_reason = null`, `attempts = 0`, `requests + 1`,
    `waiting_since = now()`. Otherwise false and no change.
  - `set_aside_stopped_analyses(p_line text, p_max_attempts int) returns int`: a `received` row with no
    attempts left and an expired claim becomes `failed` with a plain reason. Without it a run that dies
    three times would stay `received` for ever, with nothing to press.
  - `claim_suggestion_check(p_id uuid, p_lease_seconds int)`: `runs + 1` and a claim, when not done and not
    claimed; returns the row or nothing.
  - `finish_suggestion_check(p_id uuid, p_requests int) returns boolean`: `done_at = now()` when `requests`
    still equals `p_requests`; otherwise gives the claim back, sets `waiting_since = last_requested_at` and
    returns false.
  - `release_suggestion_check(p_id uuid, p_error text)`: gives the claim back and keeps the error.
- `claim_transcripts`, `fail_analysis` and the rest stay as they are. The code on `develop` keeps working
  on this schema: it still analyses inline, and the checks it leaves open are done by the first sweep.

### 2. Test the migration

- `supabase/tests/background_work.test.sql`, made-up rows, rolled back:
  - the same content under another delivery id is a duplicate, with one transcript; the same words on
    another call are stored; other words on the same call are still `call_already_has_transcript`;
  - a refused or unanswered recording is still refused, also with known content;
  - `save_analysis` leaves one open check; a second analysis raises `requests` and adds no row;
  - finishing with an old `requests` leaves the check open, with the right number closes it, and the next
    analysis opens a new one;
  - the event id is the same when asked twice, and new after a claim, after `request_analysis` and after
    15 minutes;
  - `due_work` leaves out a claimed row, a set-aside row, a row without text and another line;
  - `request_analysis` refuses an analysed, a waiting and a claimed row;
  - removing a script version removes its check.
- Add `suggestion_check` to the record tables in `supabase/tests/access.test.sql` and
  `tests/audit/n-database-access.test.ts`.
- `tests/setup/purge.sql`: a rule for `suggestion_check` (`script_version in (select version from
t_version)`) and its place in the delete order before `script_version`. The purge switches cascades
  off, so without this rule rows are left behind pointing at nothing.
- Run `yarn test:pgtap`. Only when it passes, write the backup named in the profile's Protected section and
  run `supabase migration up`. From then on the file is frozen; a correction is a new file.

### 3. Add the runner's client and keep tests away from it

- `yarn add inngest` (4.28.1 is current). Read its types in `node_modules/inngest` rather than relying on
  memory: triggers are in the first argument of `createFunction`, and keys belong to the client.
- `src/lib/background/client.ts`: `new Inngest({ id: "capzy-partner-finder", isDev })`, where `isDev` is
  `false` when `NODE_ENV` is `production` and undefined otherwise. A stray `INNGEST_DEV` in production would
  switch off the signature check of an address that is open to the internet.
- `vitest.config.ts`: in both projects set `INNGEST_DEV`, `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` and
  `INNGEST_BASE_URL` to empty. The network guard allows this machine, so without this a test could send
  made-up rows to the owner's dev server, whose worker would analyse them with the paid model. With no key
  and no dev mode the client refuses to send before any request.

### 4. Turn the analysis into steps

In `src/lib/learning/analyse.ts`, with a small type `Steps = { run<T>(id: string, work: () => Promise<T>):
Promise<T> }` so that the code does not import the runner. What a step returns must survive JSON.

- `analyseTranscript(callId, steps, deps)`:
  1. `claim`: read the row. Stop when it is analysed, has no text, or has no attempts left; the last one
     because `claim_transcripts` lets a named call through whatever its attempts. Then call
     `claim_transcripts` with `p_call_id` and a claim of 600 seconds. Nothing claimed: return
     `not_claimed`.
  2. `ask-model`: load the call, its own script version and the lines, ask the model, return its text or a
     reason. The transcript itself is never returned from a step, because step results are kept by the
     runner.
  3. `verify-and-save`: load the lines again, `parseModelText`, `verifyAnalysis`, `save_analysis`.
  4. Any reason, or an error that outlived the step's retries: step `fail` with `fail_analysis`.
- The claim is longer than the slowest model step: the client in `src/lib/extract/model.ts` waits up to 60
  seconds per try and tries again itself.
- Keep every message a person can read today, including the one for a missing `OPENROUTER_API_KEY`.
- Remove `processPending`, `ProcessResult` and `analyseBatch`. Nothing in the app may do this work inside a
  request any more.

### 5. Turn the suggestion check into steps

In `src/lib/learning/proposals.ts`, replace `refreshProposals(deps)` with
`refreshProposals(version, steps, deps)`:

- `read`: the line of the version. If the version is no longer the newest of its line there is nothing to
  do. Otherwise the doubts that need a new suggestion, each with its step and action.
- `word-<doubt>` for each: the wording, one AI call, checked by `draftProblem` as today.
- `write-<doubt>`: read the evidence again and insert with today's upsert, so the counts are fresh and a
  second run changes nothing. `script_changed` still ends the run quietly.
- `counts`: bring the counts and the supporting calls of open suggestions up to date. Decided and carried
  suggestions stay as they are.

Add `runSuggestionCheck(checkId, steps, deps)`: claim, `refreshProposals`, `finish_suggestion_check` with the
`requests` seen at the claim; on an error that outlived the retries, `release_suggestion_check`.

### 6. Send, sweep, and the three functions

- `src/lib/background/due.ts`:
  - `sendDueWork(target, send)`: `target` is `{ ref }` or `{ line }`. Reads `due_work` and sends the events
    in one request: `transcript/analysis.due` with `callId`, `suggestions/check.due` with `checkId` and
    `scriptVersion`. Returns how many. Throws on error.
  - `notifyDueWork(ref)`: the same for use inside a request. It waits at most 2 seconds, never throws, and
    logs one line when it fails. The row is already saved, so a lost event only means waiting for the
    sweeper.
  - `backgroundWorkAge(line)`.
- `src/lib/background/sweep.ts`, `sweep({ line, send })`: `delete_expired_transcripts` (it ran inside
  `processPending` before), `set_aside_stopped_analyses`, `sendDueWork`, then log one JSON line with
  `waiting`, `oldestSeconds`, `setAside` and `sent`: as an error above the limit, otherwise as information.
  The log line is written also when sending fails.
- `src/lib/background/functions.ts`:
  - `analyse-transcript`: concurrency 5, retries 2, then a last step that sends the due work of the same
    call id, which is now its suggestion check.
  - `check-suggestions`: concurrency 1 per `event.data.scriptVersion`, retries 2. When the check is still
    open after finishing, a last step sends its event again.
  - `sweep-background-work`: cron `*/2 * * * *`, one step, concurrency 1.
  - Checkpointing is off for the first two: one step per request, so each model call gets the full time
    limit of a request to itself.
- `src/app/api/inngest/route.ts`: `serve` from `inngest/next`, exporting GET, POST and PUT, with
  `maxDuration = 300`. A model step can take over three minutes when every try times out.
- `src/proxy.ts`: let exactly `/api/inngest` through for GET, POST and PUT, with a comment naming its lock:
  the runner's signature, checked by `serve`. Extend `tests/proxy.test.ts`: other methods and any longer
  path stay behind the password.
- Settings in `src/lib/learning/settings.ts`: claim seconds 600, analyses at the same time 5, the limit of
  300 seconds for the signal.

### 7. Webhook, call page and Retry

- `handleTranscriptWebhook`: after `stored`, await `notifyDueWork(callId)`. This is the one place: the
  recording tool's route, the call page and the list simulation all go through it. Take the sender as an
  optional argument for tests. Update the description of the answers with `same_content`.
- `src/app/api/webhooks/transcript/route.ts`: remove `after()` and `processPending`.
- `simulateCallAction`: remove `after()`. `callLearningAction`: read only.
- `retryAnalysisAction`: `request_analysis`, then `notifyDueWork`; returns `{ asked: boolean }` or null.
- `CallScreen.tsx`: after Retry it reads the state once; the row is `received`, so the existing poll takes
  over and the existing text "Analysing in the background" is shown.

### 8. "Run simulated calls" in parallel

- `simulateGroup`: `simulateBatch` 10. Start the calls one after another as now (a quick database call
  that applies the call rules), then write the conversations and save the results of the batch 5 at a time.
  Keep the lease, the time budget, the skipped firms and the problems as they are. The time budget is
  checked before each new firm.
- `advanceCall` no longer analyses. `processed[].analysis` goes away.
- `unfinished` means: no transcript or no result yet. `remaining` counts those firms and firms not
  started, and the lease is given back when it is 0.
- `SimulationProgress` gets `analysing` (transcripts `received`, or `failed` with attempts left) and
  `suggestionCheckWaiting` (an open check for the newest version of the line). Without the second one the
  screen would say "No script improvement was found" while the check is still running.
- New lead-only action `simulationProgressAction(groupId)`.
- `SimulationControls.tsx`: when a step answers `done`, read the progress every 2.5 seconds until nothing is
  analysing and no check waits, then show the existing closing message. Show "Analysing N conversations"
  meanwhile. After 3 minutes stop waiting and say: "All simulated calls are done. N conversations are still
  being analysed in the background." The person may leave the page at any point.

### 9. The signal on the checks page

- `src/lib/checks/index.ts`: an eleventh check, `background_work_waiting`, "No background work has been
  waiting for more than 5 minutes". Pass with the age or "nothing is waiting"; fail above 300 seconds with
  the age, the kind and the number waiting. Name the number set aside in both cases. It does not depend on
  a city's list.
- `src/components/BackgroundWork.tsx`, a server component above the city box on `/checks`, in its own
  `Suspense`: "Oldest waiting background work: none" or, for example, "7 minutes (limit 5 minutes)", with
  the existing `pill` tones. It is shown also when no city has been searched, and says so plainly when the
  number cannot be read.
- "Ten checks" becomes "Eleven checks" in `how-we-chose/page.tsx` and in the README (two places).

### 10. Update the existing tests

- `tests/setup/run-now.ts`: `runNow`, a `Steps` that runs each step at once and passes its result through
  JSON; `analyseNow(callId, deps)`, which runs `analyseTranscript` and then the open check of its version.
- Replace `processPending` and the old `refreshProposals` call in the tests with these. Keep what every test
  asserts, above all in `tests/audit/r2-learning-loop.test.ts`: four at once and the model asked once, a
  finished analysis never redone, one suggestion per version and doubt.
- "A transcript whose analysis failed three times can still be analysed later" now goes through
  `request_analysis`, and first shows that without it a repeated event does nothing.
- The list simulation tests run the due work of their own line after the calls; the test of the outage
  asserts that every call is analysed in the end.
- `route.test.ts` of the webhook: nothing is put off until after the answer; a runner that is down does not
  change the answer; no event for a duplicate or a refused delivery.
- `tests/lead-only-actions.test.ts`: Retry reaches `request_analysis`; the new action is for a lead only.

### 11. Write the new tests

As listed under Test Coverage. Every row is made-up and marked as `tests/setup/purge.sql` defines, every
sweep in a test names the test's own line, and every sender and model is a fake.

### 12. Settings, local development and documentation

- `.env.example`: `INNGEST_EVENT_KEY=`, `INNGEST_SIGNING_KEY=` (production), `INNGEST_DEV=` (set to 1 on a
  developer's machine only).
- `.github/workflows/ci.yml`: placeholders for the two keys in the Build step.
- `scripts/worker-dev.sh` and `yarn worker:dev`: `inngest/inngest:v1.60.0` in Docker, port 8288 bound to
  127.0.0.1, `inngest dev --no-discovery -u http://host.docker.internal:${PORT:-3000}/api/inngest`. Docker is
  already needed for the database, and the npm package of the tool downloads a program at install time,
  which this way is not needed. Discovery is off so that it never finds a server of another worktree.
- `README.md`:
  - "Is it a distributed system": rows for "stored but not analysed", "analysed but not checked", "the same
    recording under two ids", "an event is sent twice or lost" and "the worker is down".
  - Architecture drawing and the paragraph under it: the runner, and that the webhook only stores.
  - "Trade-offs": replace "No scheduler". Say that the sweeper runs in the same runner as the worker, so
    when the runner is down only the number on the checks page shows it; that the model's answer, with
    short quotes, is kept by the runner as a step result, which is fine for made-up calls and needs
    encryption before real ones; and that the call page still polls.
  - "Future steps": narrow "Background search and monthly refresh of facts" to the search; adjust the
    instrumentation row, which names the late background analysis.
  - "Run it locally": set `INNGEST_DEV=1`, start `yarn worker:dev` in a second terminal; without it
    transcripts are stored and wait. "Repo layout": `src/lib/background`.
- `docs/ci.md`: the new secrets, and the release order: create the runner's app, set both keys in Vercel,
  deploy, let the runner sync `/api/inngest`, then look at the number on the checks page. Until the keys are
  set nothing is analysed. If deployment protection covers production, the runner needs a way through it.
  Compare the sweeper's 720 runs a day with the limit of the chosen plan.
- `docs/ci.md`: add `suggestion_check` to the record tables.
- `.adw/project.md`, under the existing headings: the three `INNGEST_*` variables among those exported
  empty, ports 8288 and 8289 as the owner's, and `yarn worker:dev` as something a run never starts: its
  sweeper would work on the owner's real rows, and with an empty model key mark them as failed.

### 13. File the follow-up

Search the open issues first, then create one with `gh issue create`: "Call page: push the finished analysis
instead of polling". The body says what is needed (see "Decision on the live update") and that the poll is a
plain read. No label that starts the workflow.

### 14. Browser evidence for the review

There is no end-to-end suite. The review opens these at 1920x1080 and 375x667 and presses nothing:

- `/checks`: the line "Oldest waiting background work" above the city box, with its state.
- `/how-we-chose`: "Eleven checks".
- `/`: the Simulation control looks as before.

The run loop, Retry and the worker write data, so their evidence is the diff and the tests.

### 15. Run the validation commands

Run every command below, in order, and fix what fails.

## Testing Strategy

### Unit Tests

- `due.test.ts`: the events built from the rows; ids and a version number only; no request when nothing is
  due; `notifyDueWork` returns within its limit when the sender hangs and does not throw when it fails.
- `functions.test.ts`: the three functions have the expected ids, triggers and limits, and the route
  exports GET, POST and PUT.
- `client.ts`: `INNGEST_DEV=1` is ignored in production.
- `analyse.test.ts`: each failure keeps its message; no step returns the transcript's lines.
- `group.test.ts`, `call-screen.test.ts`, `all-checks.test.ts`: the new counts, the state after Retry, the
  eleventh check below, at and above the limit.

### Test Coverage

| Test                                                                                                           | Layer    | What it catches that nothing catches today                             |
| -------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------- |
| Delivered while the sender fails, then one sweep: analysed, with nobody calling the call page's code           | database | A transcript that stays `received`                                     |
| Saved analysis whose event is lost, then one sweep: the third call's suggestion appears                        | database | An analysis without its suggestion check                               |
| Same delivery, same content under another id, same event five times at once: one model call, one set of doubts | database | Double work through the new paths                                      |
| An analysis saved while a check is running, 5 rounds: its doubt is counted in the end                          | database | A check that is lost because one was already open                      |
| A first run that fails: the sweep sends a new event id; after 3 failures none, until Retry                     | database | The runner dropping the second try as a duplicate                      |
| 20 firms, one of them not callable, fake model with a delay: one call per other firm, only that firm skipped   | database | Lost or doubled calls in the parallel run                              |
| The same 20: several conversations are written at the same time, never more than 5                             | database | A return to one after another                                          |
| `background_work.test.sql`                                                                                     | pgTAP    | The rules of the outbox on a database built from nothing               |
| Webhook route and `proxy`                                                                                      | unit     | Work slipping back behind the answer; the gate opened wider than meant |

### Edge Cases

- The runner is down when the transcript arrives; the webhook still answers 200 within its limit.
- A run dies after its claim: the claim expires, the id has changed, the sweep sends it again.
- A run dies three times without saving a reason: set aside, with Retry on the page.
- The transcript's text expires while it waits.
- The list is reset while its calls are being analysed: the run finds no row and ends quietly.
- A new script version starts between an analysis and its check: the check closes without a suggestion.
- The same words on two different calls are two transcripts.
- Retry pressed twice: the second press changes nothing.
- The code of the last release on the new schema, and rows stored before the migration (no hash, no
  `waiting_since`).

## Acceptance Criteria

- A transcript delivered while the worker is unavailable is analysed after the next sweep, with no page
  opened.
- The same delivery, the same content under another delivery id, and a repeated event each lead to one
  analysis and one set of doubts.
- An analysis saved without its suggestion check gets it from the sweeper.
- "Run simulated calls" on 20 firms gives one simulated call per callable firm and skips none silently, with
  5 conversations and 5 analyses at a time. The time of about a minute is measured by the owner with the
  real model, because a workflow run may not call it; the tests prove the parallel work, not the minute.
- `/checks` shows the age of the oldest waiting row, and its check fails above 5 minutes. The sweeper logs
  the same number.
- No code in a request analyses a transcript or writes a suggestion.
- `yarn worker:dev` is described in the README. No test sends to a runner, local or hosted.
- The audit tests of the learning loop pass with their guarantees unchanged, and the README sections named
  in the issue describe the new design.
- The new settings are named in `.env.example` without values and listed in `docs/ci.md`.
- The follow-up issue for the push exists.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn install --immutable`: the lock file matches the new dependency.
- `yarn check:em-dash`: house rule.
- `yarn lint`: ESLint.
- `yarn format:check`: Prettier, this plan included.
- `yarn typecheck`: types, and no use left of the removed functions.
- `yarn test:unit`: the steps, the sending, the gate, the screens' logic.
- `SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SECRET_KEY=placeholder-not-a-key APP_PASSWORD=placeholder-not-a-password SESSION_SECRET=placeholder-session-secret-of-32-chars WEBHOOK_SECRET=placeholder-not-a-secret NEXT_TELEMETRY_DISABLED=1 yarn build`:
  the build, which must also pass without the runner's keys.
- `yarn test:pgtap`: the migration on a database built from nothing.
- `yarn test:db`: the guarantees, the audit included.
- `! grep -rn "processPending" src tests`: nothing does the work inside a request.

## Notes

- New library: `inngest`, added with `yarn add inngest`. No other package.
- Where this plan departs from the words of the issue: the event id changes after an attempt or 15 silent
  minutes; the content hash includes the call id; the push on the call page becomes a follow-up. The
  reasons are above.
- At most 5 steps at a time is a careful start for the runner's plan and for the model's rate limit. It is
  one setting.
- The search pipeline is out of scope and keeps its own steps.
- After the release the first sweep picks up every transcript that is waiting today, and the number on the
  checks page may be high for a few minutes.
