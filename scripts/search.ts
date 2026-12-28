/**
 * Starts or continues the search for a city and runs it to the end.
 *   yarn tsx --env-file=.env.development scripts/search.ts "<city>"
 */
import { runSearchStep, startSearch } from "../src/lib/search";

async function main() {
  const city = process.argv.slice(2).join(" ").trim();
  if (!city) {
    console.error('Usage: yarn tsx --env-file=.env.development scripts/search.ts "<city>"');
    process.exit(1);
  }
  const { runId, alreadyRunning } = await startSearch(city, "script");
  console.log(
    alreadyRunning ? `Continuing the search for ${city}` : `Started a search for ${city}`,
  );
  let last = "";
  for (;;) {
    const run = await runSearchStep(runId);
    const line = `[${run.step}] ${run.progressText} | firms in pool: ${run.firmsInPool}`;
    if (line !== last) console.log(line);
    last = line;
    if (run.status === "done") {
      if (run.missingSources.length)
        console.log(`Missing sources: ${run.missingSources.join(", ")}`);
      console.log("Done.");
      return;
    }
    if (run.status === "failed") {
      console.error(`Failed: ${run.error}`);
      process.exit(1);
    }
    // Paused for a rate limit, or another worker holds the search: wait a little before asking again.
    if (run.progressText.startsWith("Paused") || line === last)
      await new Promise((r) => setTimeout(r, 3000));
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
