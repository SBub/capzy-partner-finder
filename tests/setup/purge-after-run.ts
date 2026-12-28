/**
 * Runs once after all database tests: removes the made-up rows they left behind.
 * The tests cannot delete calls, history or script versions as the app (the database refuses, by
 * design), so the clean-up is done by the database owner: scripts/test-purge.sh, which explains what
 * counts as made-up and proves that no real row changed. Without the local container it does nothing.
 * Rows younger than 20 minutes are left for the next purge, so that two test runs at the same time do
 * not pull rows from under each other; `yarn test:purge` removes everything at once.
 * A failed purge never fails the test run: it prints why, and `yarn test:purge` can be run by hand.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";

export default function setup(): () => void {
  return function teardown(): void {
    if (process.env.SKIP_TEST_PURGE === "1") return;
    try {
      const out = execFileSync(
        "bash",
        [
          path.resolve(__dirname, "../../scripts/test-purge.sh"),
          "--quiet",
          "--older-than",
          process.env.TEST_PURGE_OLDER_THAN_MINUTES ?? "20",
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
      if (out.trim()) console.log(out.trim());
    } catch (error) {
      console.warn(
        `test purge did not run: ${(error as { stderr?: string }).stderr ?? String(error)}`,
      );
    }
  };
}
