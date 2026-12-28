/**
 * Companies House stores company names in capitals. For reading, a name that is all capitals is shown
 * in title case. Display only: the stored name never changes. A name that already has small letters is left alone.
 */
const KEEP_UPPER = new Set([
  "UK",
  "GB",
  "LLP",
  "PLC",
  "LP",
  "CIC",
  "USA",
  "EU",
  "IT",
  "HR",
  "VAT",
  "CA",
  "II",
  "III",
  "IV",
]);
const SMALL = new Set([
  "and",
  "of",
  "the",
  "for",
  "in",
  "at",
  "by",
  "to",
  "on",
  "an",
  "a",
  "de",
  "la",
  "le",
]);
const TWO_LETTER_WORDS = new Set([
  "co",
  "my",
  "me",
  "we",
  "go",
  "no",
  "so",
  "up",
  "st",
  "dr",
  "mr",
  "ms",
]);

function word(raw: string, first: boolean): string {
  if (raw === "" || /\d/.test(raw) || raw.includes(".")) return raw; // "4U", "A.B." stay as written
  if (KEEP_UPPER.has(raw)) return raw;
  const lower = raw.toLowerCase();
  if (SMALL.has(lower)) return first ? lower[0].toUpperCase() + lower.slice(1) : lower;
  if (raw === "LTD" || raw === "LIMITED") return raw === "LTD" ? "Ltd" : "Limited";
  // Initials such as "SJ" or "KP": no vowel, or two letters that are not a common word.
  if (!/[AEIOUY]/.test(raw) || (raw.length <= 2 && !TWO_LETTER_WORDS.has(lower))) return raw;
  let out = lower[0].toUpperCase() + lower.slice(1);
  if (/^Mc[a-z]{2,}/.test(out)) out = `Mc${out[2].toUpperCase()}${out.slice(3)}`;
  // O'NEIL -> O'Neil, but TAXSAVER'S -> Taxsaver's
  out = out.replace(/^([A-Z])'([a-z])/, (_, a: string, b: string) => `${a}'${b.toUpperCase()}`);
  return out;
}

export function displayName(name: string): string {
  if (/\p{Ll}/u.test(name)) return name;
  let first = true;
  return name.replace(/[\p{L}\p{N}'.]+/gu, (raw) => {
    const out = word(raw, first);
    first = false;
    return out;
  });
}

const PERSON_TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "prof", "sir", "dame"]);

/**
 * A person as you would say the name: "SURNAME, First Middle" (how Companies House writes it) becomes "First Surname".
 * A name without a comma is only put in normal case, because we cannot tell which word is the surname.
 */
export function personName(name: string): string {
  const comma = name.indexOf(",");
  if (comma < 0) return displayName(name.trim());
  const surname = name.slice(0, comma).trim();
  const given = name
    .slice(comma + 1)
    .trim()
    .split(/\s+/)
    .filter((w) => w && !PERSON_TITLES.has(w.toLowerCase().replace(/\./g, "")));
  // A person's name has no initials to keep in capitals, so every part gets one capital letter.
  const cased = (text: string) =>
    /\p{Ll}/u.test(text)
      ? text
      : text.replace(/\p{L}+/gu, (raw, at: number) => {
          const lower = raw.toLowerCase();
          if (at > 0 && text[at - 1] === "'" && at > 2) return lower; // the "s" of a possessive
          const out = lower[0].toUpperCase() + lower.slice(1);
          return /^Mc[a-z]{2,}/.test(out) ? `Mc${out[2].toUpperCase()}${out.slice(3)}` : out;
        });
  return [given[0], surname]
    .filter(Boolean)
    .map((part) => cased(part as string))
    .join(" ");
}
