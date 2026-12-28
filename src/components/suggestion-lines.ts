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

/**
 * The live count from the back end, without the word every count on this prototype would carry. A
 * suggestion carried to a newer version says on which version its calls were made.
 */
export function countLine(countsText: string, raisedInVersion?: number, version?: number): string {
  const count = countsText.replace(/\bsimulated calls?\b/, (found) =>
    found.replace("simulated ", ""),
  );
  return raisedInVersion === version ? count : `${count} on version ${raisedInVersion}`;
}

/** One line for a suggestion that is not open: what was decided, by whom, when, and the version that came of it. */
export function decidedLine(
  proposal: Pick<ProposalView, "status" | "decision" | "scriptVersion">,
): string {
  const { decision } = proposal;
  const who = decision?.by ? ` by ${displayActor(decision.by)}` : "";
  const when = decision?.at ? `, ${formatDay(decision.at)}` : "";
  if (proposal.status === "approved" || proposal.status === "promoted") {
    const version =
      proposal.status === "promoted" ? `, promoted in version ${decision?.resultVersion}` : "";
    return `${decision?.edited ? "approved with changed wording" : "approved"}${who}${when}${version}`;
  }
  if (proposal.status === "rejected")
    return `rejected${who}${when}${decision?.reason ? `. Reason: ${decision.reason}` : ""}`;
  // Closed without a decision: the new version already answers the doubt, or it replaced the script
  // the suggestion was made for.
  if (decision?.reason?.includes("already answers this doubt")) return `closed. ${decision.reason}`;
  return `closed by version ${decision?.resultVersion ?? proposal.scriptVersion + 1}`;
}

// ---- what the page says after an action --------------------------------------------------------------

export function approvedMessage(
  doubt: string,
  result: { approved: boolean; approvedBy: string },
): string {
  return result.approved
    ? `Approved: "${doubt}". It waits to be promoted. The script in use did not change.`
    : `${displayActor(result.approvedBy)} approved this a moment ago, with the wording shown below.`;
}

export const withdrawnMessage = (doubt: string): string =>
  `Approval withdrawn: "${doubt}" is back under "To decide".`;

export const rejectedMessage = (doubt: string): string =>
  `Rejected: "${doubt}". The script did not change.`;

/** The first line says which version is in use; then one line per sentence that was added. */
export function promotedMessage(result: {
  version: number;
  created: boolean;
  promotedBy: string;
  added: { stepTitle: string; lines: string[] }[];
}): string {
  const first = `${result.created ? "" : `${displayActor(result.promotedBy)} promoted these a moment ago. `}Version ${result.version} is in use from the next call. Added:`;
  return [
    first,
    ...result.added.flatMap(({ stepTitle, lines }) =>
      lines.map((line) => `${stepTitle}: "${line}"`),
    ),
  ].join("\n");
}
