/**
 * Writes the opening line of every firm on a list that has none yet: one sentence built from a
 * quote on the firm's own website (src/lib/opening-line). The same work the city search does for a
 * new list; this is for lists made before it existed.
 *
 *   yarn opening-lines                      every list, database of .env.development
 *   yarn opening-lines --city <city>        the lists of one city
 *   yarn opening-lines --dry-run            prints firm, quote, line and cost; saves nothing
 *   yarn opening-lines --replace            also writes again for firms that already have an answer
 *   yarn opening-lines --firm <firm id>     one list firm only (with --replace to write it again)
 *   yarn opening-lines --env <file>         another env file, and so another database
 *
 * Safe to repeat: a firm that already has an answer is skipped unless --replace is given.
 */
import { db, must } from "../src/lib/db";
import { listFirmIds, writeOpeningLine, type OpeningLineOutcome } from "../src/lib/opening-line";

const AT_ONCE = 4;

function option(name: string): string | null {
  const at = process.argv.indexOf(name);
  return at >= 0 ? (process.argv[at + 1] ?? "").trim() || null : null;
}

async function main() {
  const envFile = option("--env") ?? ".env.development";
  process.loadEnvFile(envFile);
  const dryRun = process.argv.includes("--dry-run");
  const replace = process.argv.includes("--replace");
  const city = option("--city")?.toLowerCase().replace(/\s+/g, " ");

  let host = "unknown";
  try {
    host = new URL(process.env.SUPABASE_URL ?? "").host;
  } catch {
    // printed as unknown
  }
  console.log(
    `Opening lines for ${city ? `"${city}"` : "every list"}, database at ${host} (${envFile}).${dryRun ? " Dry run: nothing is saved." : ""}${replace ? " Replacing saved answers." : ""}`,
  );

  const only = option("--firm");
  const firmIds = (await listFirmIds(city ?? undefined)).filter((id) => !only || id === only);
  if (firmIds.length === 0) {
    console.log("No list firms found.");
    return;
  }
  const names = new Map<string, string>();
  for (const f of must(await db().from("firm").select("id, name").in("id", firmIds)) as {
    id: string;
    name: string;
  }[])
    names.set(f.id, f.name);

  const outcomes: OpeningLineOutcome[] = new Array(firmIds.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let i = next++; i < firmIds.length; i = next++) {
        try {
          // A dry run looks at every firm that would be written, so it also shows the saved ones again.
          outcomes[i] = await writeOpeningLine(firmIds[i], {
            dryRun,
            replace: replace || dryRun,
          });
        } catch (e) {
          outcomes[i] = {
            firmId: firmIds[i],
            saved: false,
            kind: "error",
            reason: e instanceof Error ? e.message : String(e),
            costUsd: 0,
            attempts: 0,
          };
        }
      }
    }),
  );

  const count = { line: 0, none: 0, no_pages: 0, already: 0, error: 0 };
  let cost = 0;
  for (const [i, o] of outcomes.entries()) {
    count[o.kind] += 1;
    const name = `${String(i + 1).padStart(2)}. ${names.get(o.firmId) ?? o.firmId}`;
    if (o.kind === "already") console.log(`${name}\n    already has an answer, skipped`);
    else if (o.kind === "no_pages") console.log(`${name}\n    no saved website page: no line`);
    else {
      cost += o.costUsd;
      const paid = `$${o.costUsd.toFixed(4)}, ${o.attempts} model call(s)`;
      if (o.kind === "line")
        console.log(
          `${name}\n    Line:  ${o.line}\n    Quote: "${o.quote}"\n    Page:  ${o.page.url} (situation: ${o.situation})\n    ${paid}${o.saved ? ", saved" : ""}`,
        );
      else
        console.log(
          `${name}\n    ${o.kind === "none" ? "no line" : "not written"}: ${o.reason}\n    ${paid}`,
        );
    }
  }
  console.log(
    `\n${firmIds.length} list firms: ${count.line} with a line, ${count.none} with nothing suitable, ${count.no_pages} without a saved page, ${count.already} skipped, ${count.error} not written.`,
  );
  console.log(`Cost: $${cost.toFixed(4)}${dryRun ? " (dry run, nothing saved)" : ""}.`);
  if (count.error > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
