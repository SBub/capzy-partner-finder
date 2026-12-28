import path from "node:path";
import { defineConfig } from "vitest/config";

// The test files that need the local database. Everything else is a unit test.
// A new database test is named *.db.test.ts, or added to this list.
const DB_TESTS = [
  "src/**/*.db.test.ts",
  "tests/**/*.db.test.ts",
  "tests/audit/**/*.test.ts",
  "tests/workflow.test.ts",
  "tests/learning.test.ts",
  "src/lib/playbook/playbook.test.ts",
  "src/lib/checks/checks.test.ts",
  "src/lib/search/engine.test.ts",
  "src/lib/search/steps.test.ts",
];
// No test talks to the job runner, local or hosted. The network guard lets this machine through, so a key
// or INNGEST_DEV from .env.development would send made-up rows to the developer's own worker. With these
// empty the client refuses to send before any request.
const NO_JOB_RUNNER = {
  INNGEST_DEV: "",
  INNGEST_EVENT_KEY: "",
  INNGEST_SIGNING_KEY: "",
  INNGEST_BASE_URL: "",
};
const ALL_TESTS = ["src/**/*.test.ts", "tests/**/*.test.ts"];

export default defineConfig({
  test: {
    environment: "node",
    fileParallelism: false,
    // `yarn test:coverage`: how much of the code the unit tests run. Database tests are not counted.
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}", "scripts/**/*.ts"],
      exclude: ["**/*.test.ts", "src/lib/pick/test-db.ts", "src/lib/pick/fake-db.ts"],
      reporter: ["text-summary", "text"],
    },
    // `yarn test` runs both; `yarn test:unit` and `yarn test:db` run one each.
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ALL_TESTS,
          exclude: [...DB_TESTS, "node_modules/**"],
          setupFiles: ["tests/setup/no-outside-network.ts"],
          // Not a real address: a unit test that reaches for the database fails at once, with the
          // message of no-outside-network.ts, instead of quietly using the local one.
          env: {
            ...NO_JOB_RUNNER,
            SUPABASE_URL: "http://no-database-in-unit-tests.invalid",
            SUPABASE_SECRET_KEY: "no-database-in-unit-tests",
          },
        },
      },
      {
        extends: true,
        test: {
          name: "db",
          include: DB_TESTS,
          env: NO_JOB_RUNNER,
          setupFiles: ["tests/setup/no-outside-network.ts", "tests/setup/db.ts"],
          // Before the run, the starting script and list rules are seeded, as the app does on first
          // use. After the run, the made-up rows are removed by the database owner (see the files).
          globalSetup: ["tests/setup/seed-before-run.ts", "tests/setup/purge-after-run.ts"],
        },
      },
    ],
  },
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
});
