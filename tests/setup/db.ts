/**
 * Runs before every database test file. Some of those files skip themselves when no database is
 * configured, which is right on a laptop without Docker and wrong in CI: a skipped test looks green.
 * REQUIRE_DATABASE=1 (set by the `db` job in .github/workflows/ci.yml) turns the skip into a failure.
 */
import { existsSync } from "node:fs";

if (!process.env.SUPABASE_URL && existsSync(".env.development")) {
  process.loadEnvFile(".env.development");
}

if (process.env.REQUIRE_DATABASE === "1") {
  const url = process.env.SUPABASE_URL ?? "";
  if (
    !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(url) ||
    !process.env.SUPABASE_SECRET_KEY
  ) {
    throw new Error(
      "REQUIRE_DATABASE=1, but SUPABASE_URL is not the local stack or SUPABASE_SECRET_KEY is empty.",
    );
  }
}
