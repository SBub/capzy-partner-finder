import { displayActor } from "@/lib/auth/actor-name";
import type { ProposalView } from "@/lib/learning/proposals";
import { formatDay } from "@/lib/queries/format";

/** Pure helpers for the wording of a script suggestion. */

// Words that carry no meaning of their own: two sentences are compared on the rest.
const SMALL = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "so",
  "to",
  "of",
  "in",
  "on",
  "for",
  "with",
  "at",
  "by",
  "from",
  "as",
  "is",
  "are",
  "be",
  "it",
  "its",
  "this",
  "that",
  "you",
  "your",
  "youll",
  "we",
  "our",
  "i",
  "they",
  "them",
  "their",
  "there",
  "theres",
  "has",
  "have",
  "will",
  "can",
  "do",
  "does",
  "no",
  "not",
]);
const words = (line: string) =>
  line
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

/**
 * True when two lines say the same thing: equal once case, punctuation and spacing are ignored, or the shorter
 * one shares most of its meaningful words with the other (a reworded repeat).
 */
export function sameLine(a: string, b: string): boolean {
  const wa = words(a);
  const wb = words(b);
  if (wa.join(" ") === wb.join(" ")) return true;
  const sa = new Set(wa.filter((word) => !SMALL.has(word)));
  const sb = new Set(wb.filter((word) => !SMALL.has(word)));
  const smaller = Math.min(sa.size, sb.size);
  if (smaller < 4) return false; // too short to judge by shared words
  const shared = [...sa].filter((word) => sb.has(word)).length;
  return shared / smaller >= 0.6;
}

/** The proposed lines with repeats taken out: the first of each stays. Lines the step already says are dropped too. */
export function distinctLines(lines: string[], already: string[] = []): string[] {
  const kept: string[] = [];
  for (const line of lines) {
    if ([...already, ...kept].some((other) => sameLine(other, line))) continue;
    kept.push(line);
  }
  return kept;
}

/** The live count from the back end, without the word every count on this prototype would carry. */
export function countLine(countsText: string): string {
  return countsText.replace(/\bsimulated calls?\b/, (found) => found.replace("simulated ", ""));
}

/** One line for a decided suggestion: approved or rejected, by whom, when, and the version that came of it. */
export function decidedLine(
  proposal: Pick<ProposalView, "status" | "decision" | "scriptVersion">,
): string {
  const who = proposal.decision?.by ? ` by ${displayActor(proposal.decision.by)}` : "";
  const when = proposal.decision?.at ? `, ${formatDay(proposal.decision.at)}` : "";
  if (proposal.status === "approved") {
    const version = proposal.decision?.resultVersion
      ? `, now version ${proposal.decision.resultVersion}`
      : "";
    return `${proposal.decision?.edited ? "approved with changed wording" : "approved"}${who}${when}${version}`;
  }
  if (proposal.status === "rejected")
    return `rejected${who}${when}${proposal.decision?.reason ? `. Reason: ${proposal.decision.reason}` : ""}`;
  // Approving one suggestion makes the next version; the others raised on the old version close with it.
  return `closed by version ${proposal.decision?.resultVersion ?? proposal.scriptVersion + 1}`;
}
