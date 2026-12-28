# Project profile for the issue workflow

The profile the issue workflow reads before every step: what this repository is, how it installs,
builds and tests, which ports matter and what must never run here. It is committed so that every
worktree under `trees/<adw_id>/` carries it. The nine `##` headings and their order are a contract
with the workflow's commands: add facts under them, never rename or reorder them. `README.md` and
`docs/ci.md` stay the full description; this file restates what the commands need and must be kept
in step with them.

## Identity

- name: `capzy-partner-finder`
- kind: `single-app`. One Next.js 16 app (App Router, `cacheComponents`, TypeScript) at the
  repository root, with a Postgres database (Supabase, local in Docker). No workspaces.
- default branch: `develop`. `main` is production: never push to it, never merge into it, never open
  a pull request against it.
- package manager: Yarn 4.6.0 (node-modules linker, pinned by `packageManager` and `yarnPath`,
  provided by Corepack). Never `npm`, `npx`, `pnpm` or `bun`. A one-off TypeScript script runs as
  `yarn tsx <file>`.
- Node: 24 (`.nvmrc`).
- This Next.js version differs from older ones: read the guide under `node_modules/next/dist/docs/`
  before writing code that touches routing, caching or server actions (`AGENTS.md`).

## Workspaces

| name                 | path | dev command | port variable | default port | health URL | ADW may start |
| -------------------- | ---- | ----------- | ------------- | ------------ | ---------- | ------------- |
| capzy-partner-finder | `.`  | `yarn dev`  | `PORT`        | 3000         | `/login`   | yes           |

- `yarn dev` is exactly `next dev`; it takes its port from `PORT`, so nothing passes `--port`.
- `/login` answers 200 without a session and proves the server is up. Every other page answers 307
  to `/login` until a session exists (see Review); that redirect is not a fault.
- Environment overrides, exported EMPTY before `yarn dev` on every run, so that the run's server
  cannot reach a paid outside service or the analytics project whatever the page does:
  `COMPANIES_HOUSE_API_KEY=`, `GOOGLE_PLACES_API_KEY=`, `OPENROUTER_API_KEY=`, `ANTHROPIC_API_KEY=`,
  `NEXT_PUBLIC_POSTHOG_KEY=`, `INNGEST_DEV=`, `INNGEST_EVENT_KEY=`, `INNGEST_SIGNING_KEY=`. The app
  handles each missing key with a plain message; without the `INNGEST_*` values it sends nothing to a
  job runner, and transcripts are stored and wait. Never export `CALLS_ARE_SIMULATED`.
- `target_apps` is always empty here; every command runs from the root, unfiltered.

## Install

From the worktree root, in order. The main checkout is two directories up from `trees/<adw_id>/`.

1. Copy `.env.development` from the main checkout (read by `yarn dev`, by the database tests and by
   the workflow engine). Copy nothing else: never copy `.env.production` (it describes production)
   and never copy `.env.example`. Never invent a value for a missing file, report it.
2. `yarn install --immutable`. An install that would change `yarn.lock` is a finding.
3. Verify with the build command of the Build section, exactly as written there.

Do not start the dev server during install. Do not start, stop, reset or migrate the database: the
local Supabase (Docker container `supabase_db_app`, API on 54321) is already running and is shared
with the owner's own work. If it is not running, report that and stop; never run `supabase start`
or `supabase stop`. There is no `.adw/worktree-env` hook.

## Build

- Unfiltered, with the placeholder values the CI gate uses, so the build never needs a real key and
  never reads `.env.production`:
  `SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SECRET_KEY=placeholder-not-a-key APP_PASSWORD=placeholder-not-a-password SESSION_SECRET=placeholder-session-secret-of-32-chars WEBHOOK_SECRET=placeholder-not-a-secret NEXT_TELEMETRY_DISABLED=1 yarn build`
- Never run a bare `yarn build` in a directory that holds `.env.production`.

## Tests

In the order the test phase runs them, all from the root:

1. `yarn check:em-dash` (no em-dash character in any tracked or new file).
2. `yarn lint` (ESLint; `trees/**` and `agents/**` are ignored).
3. `yarn format:check` (Prettier; write with `yarn format`). Plans under `specs/` are checked too.
4. `yarn typecheck` (`tsc --noEmit`; `trees` and `agents` are excluded).
5. `yarn test:unit` (Vitest project `unit`: no database, and a request to any host but this machine
   fails the test).
6. The build command of the Build section.
7. `yarn test:pgtap`, only when the change touches `supabase/`: builds a scratch database from all
   migrations beside the working one, runs the pgTAP suite in `supabase/tests`, drops the scratch.
8. `yarn test:db` (Vitest project `db`, against the shared local database; `yarn test:audit` is the
   subset under `tests/audit/`).

Test layers a plan may use: unit tests (`src/**/*.test.ts`, `tests/**/*.test.ts`), database tests
(named `*.db.test.ts` or listed in `DB_TESTS` in `vitest.config.ts`), pgTAP (`supabase/tests`).
E2E: none. There is no dead-code scan.

The shared database and the tests. `yarn test:db` writes to the same local database the owner works
in, so every row a test creates is made-up and marked as `tests/setup/purge.sql` defines (company
number starting `TEST`, `ZZAUDIT` or `ZZPGTAP`; names starting `TEST `, `Zz Made-Up ` or
`Audit Test `; city keys starting `zz-test-place-` or `zzaudit-`; script versions below zero). A
test never reads, changes or depends on a real row, and never uses a real city, firm or postcode.
Set-up the app's role may not do goes through `tests/setup/owner.ts`. The run cleans up through
`yarn test:purge`: it runs by itself after `yarn test:db` and leaves rows younger than 20 minutes,
so a test run of the owner going on at the same moment keeps its rows. By hand use only
`yarn test:purge --older-than 20`. The purge refuses to change anything when a real row would differ.

The git hook (`lefthook.yml`) is not switched on, so nothing runs on commit or push: run steps 1 to
4 yourself before every commit. CI (`.github/workflows/ci.yml`, jobs `check` and `db`) runs all of
the above on a throwaway database for every pull request.

## Ports

- Port 3000 belongs to the owner's own dev server on the main checkout. Never use, probe, `lsof` or
  kill it, and never treat it as this run's server.
- This run's port is in `.ports.env` at the worktree root (`PORT`, `BACKEND_PORT`, `FRONTEND_PORT`,
  `SERVICES_PORT`), written by the engine. Source it; never write, edit or delete it. Fall back to
  3000 only when the file is absent, and then only if nothing answers there.
- Reserved, never started, stopped or rebound: the local Supabase ports 54321 to 54329.
- Ports 8288 and 8289 belong to the owner's own job runner (`yarn worker:dev`). Never use, probe or
  stop it.

## Protected

The local database holds real search results and the owner's lists. They cannot be recreated.

- Never run `supabase db reset`, `supabase stop`, `supabase start`, `supabase db push`,
  `supabase link`, `scripts/dev-clean-slate.sh`, or any `supabase` or `psql` command with
  `--linked` or `--db-url`. Never run anything against production, and never read or use
  `.env.production`.
- Never start `yarn worker:dev` or any other job runner. Its sweeper works on the owner's real rows, and
  with the empty model key of a run it would mark their transcripts as failed. No run sends an event to
  a runner either, local or hosted.
- Never delete, update or truncate a real row, by any route (`docker exec ... psql` included).
  Reading the database is allowed.
- Migrations are additive only: never drop or rename a table, column or function that existing code
  or data uses, and keep the code on `develop` working on the new schema. A change is a NEW file in
  `supabase/migrations`, named with a number above the highest existing one (take the largest
  14-digit prefix on `origin/develop` and add 100). The existing numbers run ahead of the clock, so
  never use `supabase migration new` or today's time. Never edit a file that is on `develop` (all
  of them are applied in production) or that this run already applied locally.
- Applying a new migration to the local database is one command, `supabase migration up`, and only
  after (a) `yarn test:pgtap` passed with the new file and (b) a backup was written with
  `docker exec supabase_db_app pg_dump -U postgres -d postgres -Fc > <main checkout>/agents/<adw_id>/before-migration.dump`.
  After it is applied the file is frozen: a correction is another new file.
- Record tables (calls, history, statuses, lists, script versions, the do-not-contact list,
  transcripts, doubts, suggestion checks) are written only through database functions owned by `capzy_records`. A
  migration that changes or adds such a function follows the end of
  `20261228249000_records_written_only_through_functions.sql` (`docs/ci.md`).
- Never print, log, edit or stage `.env.development`, and never open `.env.production`. The one
  value a run may read is `APP_PASSWORD`, to sign in (see Review). Never put a secret in a file, a
  reply, a comment, a screenshot or a commit. `.env.example` holds names only.
- Never start a city search (`scripts/search.ts`, `scripts/pick.ts`, the City box, a `?city=` that
  is not already listed) and never call a paid service (Companies House, Google Places, OpenRouter,
  any AI model) from a test, a script or the browser. Tests use made-up answers.
- The tool contacts nobody. Every call stays simulated: no `tel:` or `mailto:` link, no code that
  phones, emails or messages, `CALLS_ARE_SIMULATED` never set to `false`.
- No real city, firm, person or postcode name in code, tests, plans or docs. Use made-up ones.
- No em-dash character in any file (`yarn check:em-dash`). Use commas, colons or parentheses.
- Never pass `--no-verify`, never force-push, never weaken a rule, a type or a test to pass a check.
- Never kill a process this run did not start. Never stage `.ports.env`, `agents/`, `trees/`,
  `adws`, `.claude`, `.playwright-mcp/`, `next-env.d.ts` or any `.env*` except `.env.example`.
- Writing: commit messages, pull request titles and bodies, code comments and docs are plain and
  describe the change only. No co-author line, no "generated with" line, and no mention of an AI
  assistant, a model or the workflow tooling.

## Documentation

- Plans: `specs/issue-<issue_number>-adw-<adw_id>-sdlc_planner-<slug>.md`; patch plans:
  `specs/patch/patch-adw-<adw_id>-<slug>.md`. Formatted with Prettier, no em-dash.
- Feature docs: none. Documentation is edited in place: `README.md` (what the product does, its
  decisions, trade-offs and how to run it) and `docs/ci.md` (the gate, migrations, release notes).
  `AGENTS.md` is written by `next dev`; never edit it.
- Read before planning: `README.md`, `docs/ci.md`, and for database work the newest migrations and
  `tests/audit/`.
- Commits: a bare type and no scope (`feat: ...`, `fix: ...`, `chore: ...`), imperative, plain.
- Required trailer: none. No `Co-Authored-By`, no `Signed-off-by`, no "Generated with".

## Review

- Open at `http://localhost:$PORT`. The app is behind a password gate. Sign in once per browser
  session: on `/login` type the value of `APP_PASSWORD` from the worktree's `.env.development`
  (read that one variable only to type it; never write its value anywhere else), then on `/welcome`
  enter the name `TEST reviewer` and the role the spec is about (Sales lead for the Script page).
  One attempt: wrong passwords are counted in the shared database and lock the owner out, so if the
  password is refused, stop and report.
- Pages: `/` (the list of firms of the first saved city), `/firms/<firmId>` (tabs; open a firm from
  the list), `/script`, `/results`, `/checks`, `/how-we-chose`. Capture the pages the spec changes
  at desktop 1920x1080 and mobile 375x667, full page, into
  `agents/<adw_id>/<agent_name>/review_img/` in the worktree.
- The review reads, it does not write: the pages show the owner's real data. Never press Call, save
  a result, reserve a firm, approve, reject or promote a suggestion, run or reset a simulation,
  report "something is wrong", or type a city. Evidence for anything that writes is the diff and
  the database tests on made-up rows, not a click.
- A server action, a database function, a migration or a script has no rendered surface: no visual
  review, evidence is the diff, the tests and the spec's commands.
- Browser automation is the Playwright MCP server in `.mcp.json`: the devDependency
  `@playwright/mcp`, pinned to exactly `0.0.81`, run through `yarn playwright-mcp` (never
  `yarn dlx`), configured by `playwright-mcp-config.json` (headless chromium, 1920x1080).
