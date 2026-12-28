/**
 * Creates group 1 for a city if it does not exist yet, and prints the current group.
 * With --dry-run nothing is saved: it prints who would pass, who is left out and why, and the list it would make.
 * Usage: yarn tsx --env-file=.env.development scripts/pick.ts "<city>" [--dry-run]
 */
import { db, must } from "../src/lib/db";
import {
  currentGroup,
  currentListRules,
  loadCandidates,
  pickGroup,
  selectCallableGroup,
  tallyChecks,
} from "../src/lib/pick";
import { numberNeededAmong } from "../src/lib/pick/rules";

const SLOT_WORDS: Record<string, string> = {
  solo: "solo",
  small_team: "small team",
  not_confirmed: "size not confirmed",
};

async function main() {
  const city = process.argv[2]?.trim();
  if (!city) {
    console.error('Usage: tsx --env-file=.env.development scripts/pick.ts "<city>"');
    process.exit(1);
  }
  const cityKey = city.toLowerCase();
  if (process.argv.includes("--dry-run")) return dryRun(cityKey);
  let group = await currentGroup(cityKey);
  if (!group) {
    const made = await pickGroup(cityKey, 1, "script");
    console.log(made.created ? "Group 1 created." : "Group 1 already existed.");
    group = await currentGroup(cityKey);
  }
  if (!group) throw new Error("the group could not be read back");

  const names = new Map<string, string>();
  const ids = group.members.map((m) => m.firmId);
  if (ids.length > 0) {
    const firms = must(await db().from("firm").select("id, name").in("id", ids)) as {
      id: string;
      name: string;
    }[];
    for (const f of firms) names.set(f.id, f.name);
  }
  console.log(
    `Group ${group.seq} for "${group.cityKey}", list rules version ${group.rulesVersion}, ${group.members.length} firms.`,
  );
  if (group.note) console.log(`Note: ${group.note}`);
  for (const m of group.members) {
    console.log(
      `${String(m.position).padStart(2)}. [${SLOT_WORDS[m.slot] ?? m.slot}] ${names.get(m.firmId) ?? m.firmId}\n    ${m.reason}`,
    );
  }
}

async function dryRun(cityKey: string) {
  const { version, rules } = await currentListRules();
  // Map listings are asked live, only as far down the order as needed. Nothing is saved, no number is kept.
  const selection = await selectCallableGroup(await loadCandidates(cityKey), rules);
  const tally = tallyChecks(selection.candidates, rules);
  const lines = (counts: Record<string, number>) =>
    Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `  ${String(n).padStart(4)}  ${k}`)
      .join("\n") || "  none";
  console.log(`Dry run for "${cityKey}", list rules version ${version}. Nothing is saved.`);
  console.log(
    `${tally.total} firms in the pool. ${tally.passed} pass the checks so far, ${tally.total - tally.passed} are left out.`,
  );
  console.log(
    `Of those that pass: ${tally.fullInformation} with full information, ${tally.somethingToAsk} with something to ask on the call.`,
  );
  console.log(`Pass, by size:\n${lines(tally.passedBySize)}`);
  console.log(`Pass, but missing (one firm can miss several):\n${lines(tally.missingCounts)}`);
  console.log(`Left out, by reason:\n${lines(tally.leftOut)}`);
  if (rules.needsPhone) {
    console.log(
      `Phone check: ${selection.asked.size} firms without a website number were looked up, ${selection.requests} paid requests to Google, ${selection.notChecked} could not be checked.`,
    );
    console.log(
      `Firms further down the order were not asked: "pass" above includes firms whose phone number is still unknown.`,
    );
  }
  const bySlot: Record<string, number> = {};
  for (const m of selection.members) bySlot[m.slot] = (bySlot[m.slot] ?? 0) + 1;
  console.log(`The list would have ${selection.members.length} firms:\n${lines(bySlot)}`);
  if (selection.note) console.log(`Note: ${selection.note}`);
  const reasons = process.argv.includes("--reasons");
  if (reasons)
    for (const m of selection.members)
      console.log(`${String(m.position).padStart(2)}. [${m.slot}] ${m.reason}`);
  if (rules.needsPhone) {
    const needed = numberNeededAmong(selection.candidates, rules, 20);
    console.log(
      `Number needed (first ${needed.length}, in list order; these pass every other check):`,
    );
    for (const [i, n] of needed.entries())
      console.log(
        `${String(i + 1).padStart(2)}. ${n.name} [${n.sizeLabel}]${reasons ? `\n    ${n.reason}` : ""}`,
      );
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
