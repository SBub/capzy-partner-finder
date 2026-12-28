/**
 * Fills the gaps that the script and the follow-up message leave open: "[name]", "[me]" or "[your name]",
 * and "[true reason from the firm's sheet]". What we know is written in. What we do not know stays a gap
 * with a plain label, so the page can highlight it.
 */
export type Fill = {
  /** First name of the person to ask for. */
  theirName: string | null;
  /** The signed-in salesperson. */
  myName: string | null;
  /** The true reason for the call, from the firm's call sheet. */
  reason: string | null;
};
export type Piece = { kind: "text"; text: string } | { kind: "gap"; label: string };

const PLACEHOLDER = /\[(name|me|your name|true reason[^\]]*)\]/gi;

function slot(inside: string): { key: keyof Fill; label: string } {
  const word = inside.toLowerCase();
  if (word === "name") return { key: "theirName", label: "their name" };
  if (word === "me" || word === "your name") return { key: "myName", label: "your name" };
  return { key: "reason", label: "reason for the call" };
}

export function fillPlaceholders(text: string, fill: Fill): Piece[] {
  const pieces: Piece[] = [];
  const push = (more: string) => {
    if (more === "") return;
    const last = pieces.at(-1);
    if (last?.kind === "text") last.text += more;
    else pieces.push({ kind: "text", text: more });
  };
  let from = 0;
  for (const match of text.matchAll(PLACEHOLDER)) {
    push(text.slice(from, match.index));
    const { key, label } = slot(match[1]);
    const value = fill[key]?.replace(/\s+/g, " ").trim();
    if (value) push(value);
    else pieces.push({ kind: "gap", label });
    from = match.index + match[0].length;
  }
  push(text.slice(from));
  return pieces;
}

/** Plain text for copying or editing. A gap that is still open is written as "[their name]". */
export function piecesToText(pieces: Piece[]): string {
  return pieces.map((piece) => (piece.kind === "text" ? piece.text : `[${piece.label}]`)).join("");
}

/** The labels of the gaps that are still open, each once. */
export function openGaps(pieces: Piece[]): string[] {
  return [...new Set(pieces.flatMap((piece) => (piece.kind === "gap" ? [piece.label] : [])))];
}

/** One part of a script step: words to say aloud, or an instruction for the salesperson. */
export type Line = { kind: "say" | "do"; text: string };

/**
 * Splits a script text into the words to say (what the script puts between double quote marks)
 * and the instructions around them. A text with no quote marks is one instruction.
 */
export function splitSpoken(text: string): Line[] {
  const lines: Line[] = [];
  text.split('"').forEach((part, index, parts) => {
    // Odd parts are inside quote marks. A last odd part has no closing mark, so it is not speech.
    const spoken = index % 2 === 1 && index < parts.length - 1;
    const clean = part.replace(/\s+/g, " ").trim();
    if (clean) lines.push({ kind: spoken ? "say" : "do", text: clean });
  });
  return lines;
}
