/**
 * Runs once before all database tests: puts the starting script and the starting list rules in the
 * database, the same way the app does on its first use (`ensureSeed`, which adds what is missing and
 * never changes a version that exists).
 * Why: a database built fresh from the migrations, as in CI, has no script version and no list rules
 * version. A test that asks for "the first rules version" or "the current script" then found a row
 * only when the database had been used before, or when another test file had seeded it earlier in
 * the same run. With this step no test depends on what was left in the database, or on file order.
 * Only the local database is ever seeded. Without one, the step does nothing, and with
 * REQUIRE_DATABASE=1 (CI) a failure here stops the run.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { ensureSeed } from "@/lib/playbook";

const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/;

export default async function setup(): Promise<void> {
  const envFile = path.resolve(__dirname, "../../.env.development");
  if (!process.env.SUPABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);
  const required = process.env.REQUIRE_DATABASE === "1";
  if (!LOCAL.test(process.env.SUPABASE_URL ?? "") || !process.env.SUPABASE_SECRET_KEY) {
    if (required) {
      throw new Error(
        "REQUIRE_DATABASE=1, but SUPABASE_URL is not the local stack or SUPABASE_SECRET_KEY is empty.",
      );
    }
    return;
  }
  try {
    await ensureSeed();
  } catch (error) {
    if (required) throw error;
    console.warn(`the starting script and list rules were not seeded: ${String(error)}`);
  }
}
