/**
 * Runs every check for a city and prints the results.
 * Usage: yarn tsx --env-file=.env.development scripts/checks.ts "<city>"
 */
import { runChecks } from "../src/lib/checks";

async function main() {
  const city = process.argv[2]?.trim();
  if (!city) {
    console.error('Usage: tsx --env-file=.env.development scripts/checks.ts "<city>"');
    process.exit(1);
  }
  const results = await runChecks(city.toLowerCase());
  const mark = { pass: "PASS   ", fail: "FAIL   ", not_run: "NOT RUN" } as const;
  for (const r of results) console.log(`${mark[r.status]}  ${r.title}\n         ${r.detail}`);
  const failed = results.filter((r) => r.status === "fail").length;
  const notRun = results.filter((r) => r.status === "not_run").length;
  console.log(`\n${results.length - failed - notRun} passed, ${failed} failed, ${notRun} not run.`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
