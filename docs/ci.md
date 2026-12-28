# CI gate

Branches: work happens on `develop`; `main` is production.

## What runs on every pull request and on every push to `develop` (`.github/workflows/ci.yml`)

No secrets are needed. Job `check`: no em-dash in any file, ESLint, Prettier, TypeScript, the unit tests, and a production build with placeholder values. Job `db`: on the runner's own throwaway Docker database it rebuilds the schema from `supabase/migrations`, runs the pgTAP tests in `supabase/tests` (the rules the database itself enforces), then the tests that need a database. No test can reach an outside service: a request to any host but the local machine fails the test.

Locally: `yarn ci` runs the steps of `check` except the build. `yarn test:db` runs the database tests against the local Supabase. `yarn test:pgtap` builds a scratch database from the migrations next to the working one, runs pgTAP there and drops it. Never run `supabase db reset` on a machine whose local data matters. `yarn format` formats everything.

## Production migrations (`.github/workflows/migrations.yml`)

When `develop` is merged into `main`, the job `migrate` applies the pending migrations to production with `supabase db push`, one run at a time. A pull request into `main` runs `prod-migration-sync`, which only reads production's migration history and fails when it differs from the repository. Both need the repository secret `SUPABASE_DB_URL`; while it is missing they print one notice and pass.

Order of a release: the migration must finish before the new code serves traffic. In Vercel set the production branch to `main` and add the GitHub check `migrate` under Deployment Checks, so the deployment is promoted only after the migration passed. This is not set up yet. Because the old code runs on the new schema for a moment, a migration must keep the old code working.

A migration file is never edited after it reached production: a change is a new file. A new file needs a timestamp later than the last one in production, otherwise `migrate` refuses it.

The permanent tables (do-not-contact list, status history, profile at first contact, calls, script versions) refuse UPDATE, DELETE and TRUNCATE: the right to TRUNCATE is taken from the app's role and a trigger refuses it for everyone else. The pgTAP suite checks it.

The record tables (calls, history, statuses, lists, script versions, the do-not-contact list, transcripts, doubts, suggestion checks) can be written only through database functions: the app's role has SELECT on them and nothing else. Those functions belong to the no-login role `capzy_records` and run with its rights. A later migration that changes one of them cannot simply `create or replace` it as the migration user: it must take the role for the statement, as the end of `20261228249000_records_written_only_through_functions.sql` shows (grant the role with SET, change, revoke), and keep `security definer`, the pinned `search_path` and the grants. A new function that writes a record table needs the same treatment in its own migration.

The table of script suggestions (`script_proposal`) is stricter than an ordinary table and looser than a record table: from the app's role it takes only a new open suggestion and later its counts. Every decision (approve, withdraw, reject, promote) goes through a function (`approve_suggestion`, `withdraw_approval`, `reject_proposal`, `promote_approved`), because an approval that waits is put into the script by the next promotion.

Release note: a real "do not contact" record (the permanent one) is written only by a real call. Every call is saved as simulated while `CALLS_ARE_SIMULATED` is not set or is `true`; the value `false` is refused when the server starts ("real calls are not built in this prototype"). Do not set it in any environment.

Release note: the login limit reads the client address from the header named by `LOGIN_ADDRESS_HEADER` (default `x-vercel-forwarded-for`, which Vercel sets and a client cannot overwrite), then `x-real-ip`. Behind another platform, set the header that platform writes.

Release note: the Firms page and the picking of a list read a city's firms through the database function `list_pool` (migration `20261228249600_list_pool_in_one_read.sql`). It must be in production before the new code serves traffic. Until then "Number needed" stays hidden and a new list cannot be picked; the saved list still shows.

Release note: transcripts are analysed by a job runner (Inngest) that calls the app at `/api/inngest`. It needs two secrets in Vercel, for production only: `INNGEST_EVENT_KEY` (the app sends events) and `INNGEST_SIGNING_KEY` (the app checks that a call comes from the runner). Never set `INNGEST_DEV` there; production ignores it. The order for the first release:

1. Create the app in the runner's dashboard, and compare its limits with what the sweeper alone uses: one run every 2 minutes, 720 a day, before any analysis.
2. Set both keys in Vercel, then deploy (the migration first, as above).
3. Let the runner sync `https://<the app>/api/inngest`. If deployment protection covers production, the runner needs a way through it.
4. Open the checks page and look at "Oldest waiting background work". The first sweep picks up every transcript that was waiting, so the number may be high for a few minutes; then it must fall.

Until the keys are set, transcripts are stored and nothing is analysed. Nothing is lost: the first sweep finds them.

Test set-up that the app's role may not do (a made-up script line, a demo list, a status to start from) goes through `tests/setup/owner.ts`, as the database owner inside the local container.

The tests clean up their made-up rows as the database owner, not as the app: `yarn test:purge` (also run automatically after the database tests). It does nothing when the local container is absent, as in CI, where the database is thrown away.

## Not done yet

- Staging environment: a hosted copy of production where a release is tried first.
- End-to-end tests against a preview: a browser clicks through list, firm, call and result on the deployed preview.
- Evals for the LLM calls (website extraction, opening line, call analysis, script proposal): a fixed set of made-up cases with known answers, run before any change of prompt or model.
- Backups and a rollback drill: restore production from a backup once, on purpose, and time it.
- Deploy smoke test: after each release, one automatic check that the live site answers and can read the database.
- Lint of new migrations for changes that break the running code, and a dead-code check.
- The git hook (`lefthook.yml`) is written but not switched on: `yarn lefthook install`.
