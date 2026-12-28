/** Finds the company number a firm prints on its own website. Pure: no database, no network. */

/** Letter prefixes Companies House really uses (Scotland, Northern Ireland, partnerships). Anything else is not a company number. */
const PREFIXES = ["SC", "NI", "OC", "SO", "NC", "LP", "SL", "NL"];
const NUMBER = new RegExp(
  `(?<![A-Za-z0-9])(\\d{8}|(?:${PREFIXES.join("|")})\\d{6})(?![A-Za-z0-9])`,
  "gi",
);
/** Words that say "the next number is a company number". */
const LEAD =
  /(compan(?:y|ies)\s+(?:registration\s+|reg\.?\s+|registered\s+)?(?:number|no\b\.?|num\b\.?|#)|company\s+reg(?:istration)?\b\.?|registration\s+(?:number|no\b\.?)|registered\s+(?:number|no\b\.?)|registered\s+in\s+(?:england|scotland|wales|northern\s+ireland|the\s+uk|the\s+united\s+kingdom|great\s+britain)|registered\s+company|companies\s+house)/gi;
/** A word between the lead and the number that means the number is something else. */
const OTHER_NUMBER =
  /\b(vat|tel|telephone|phone|fax|mobile|account|sort|fca|ico|firm|licen[cs]e|membership|charity|utr)\b/i;
const MAX_GAP = 45;

export type NumberOnPage = { number: string; quote: string };

/**
 * Company numbers written on a page, each with the exact piece of text that shows it.
 * Strict on purpose: 8 digits, or 2 known letters and 6 digits, standing alone, within a few words
 * after "company number", "registered in England", "registration no" and the like, with no other
 * digits in between. Phone, VAT, bank and membership numbers do not pass.
 */
export function companyNumbersOnPage(text: string): NumberOnPage[] {
  const out = new Map<string, NumberOnPage>();
  for (const m of text.matchAll(NUMBER)) {
    const at = m.index!;
    // A number that continues after a space ("0123 4567 89 01") is a phone or VAT number.
    if (/^\s?\d/.test(text.slice(at + m[0].length)) || /\d\s?$/.test(text.slice(0, at))) continue;
    const windowStart = Math.max(0, at - 120);
    const before = text.slice(windowStart, at);
    let lead: RegExpMatchArray | null = null;
    for (const l of before.matchAll(LEAD)) lead = l;
    if (!lead) continue;
    const gap = before.slice(lead.index! + lead[0].length);
    if (gap.length > MAX_GAP || /\d/.test(gap) || OTHER_NUMBER.test(gap)) continue;
    if (/\bvat\s*$/i.test(before.slice(0, lead.index!))) continue; // "VAT registration number"
    const number = m[1].toUpperCase();
    if (!out.has(number))
      out.set(number, { number, quote: text.slice(windowStart + lead.index!, at + m[0].length) });
  }
  return [...out.values()];
}

const LEGAL_ENDING = /^(limited|ltd\.?|llp|plc)$/i;
/** Words that say what kind of firm it is. A name made only of these is not enough to recognise a company. */
const COMMON_WORDS =
  /^(accountants?|accountancy|accounting|bookkeeping|tax|chartered|certified|services|solutions|consulting|consultants|associates|partners|group|business|financial|the|and|&|co\.?|company|uk)$/i;
/** More name words and then a legal ending: the phrase was only the start of a longer company name. */
const LONGER_NAME_AFTER =
  /^\s+(?:[A-Z&][A-Za-z&]*\s+){1,3}(?:limited|ltd|llp|plc|Limited|Ltd|Plc|LIMITED|LTD|LLP|PLC)(?![A-Za-z])/;
/** A capitalised word directly before, inside the same sentence: the phrase was only the end of a longer name. */
const LONGER_NAME_BEFORE = /(?<![.:;|!?]\s*)\b[A-Z][A-Za-z]+\s+$/;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Finds a company's registered name written on a page, as a phrase: same words in the same order,
 * any upper or lower case, any spacing, "&" and "and" alike, with or without LIMITED / LTD / LLP.
 * Returns the exact piece of the page, or null.
 * A name that is one word, or only common words ("Accounting Services Limited"), is accepted only
 * when the page writes it WITH its legal ending: otherwise any page with that word would match.
 * A phrase that is only part of a longer company name does not count.
 * mode "full_legal_name": stricter, for a listing that has nothing else in common with the firm:
 * the legal ending must be there, and no capitalised word may stand directly before the name.
 */
export function companyNameOnPage(
  text: string,
  companyName: string,
  mode: "phrase" | "full_legal_name" = "phrase",
): string | null {
  const words = companyName.trim().split(/\s+/).filter(Boolean);
  while (words.length && LEGAL_ENDING.test(words[words.length - 1])) words.pop();
  if (!words.length) return null;
  const parts = words.map((w) =>
    /^(&|and)$/i.test(w) ? "(?:&|and)" : escape(w.replace(/[.,]+$/, "")),
  );
  const needsEnding =
    mode === "full_legal_name" || words.length < 2 || words.every((w) => COMMON_WORDS.test(w));
  const gap = "[.,]?\\s+";
  const ending = `(?:${gap}(?:limited|ltd|llp|plc))`;
  const pattern = `(?<![A-Za-z0-9])${parts.join(gap)}${ending}${needsEnding ? "" : "?"}(?![A-Za-z0-9])`;
  for (const m of text.matchAll(new RegExp(pattern, "gi"))) {
    const after = text.slice(m.index! + m[0].length);
    // "Example Accounting Travel Ltd" is a longer, different company, not "Example Accounting".
    if (!/(limited|ltd|llp|plc)$/i.test(m[0]) && LONGER_NAME_AFTER.test(after)) continue;
    // In the strict mode the name must also not be the tail of a longer one ("Great Example Accounting Ltd").
    if (mode === "full_legal_name" && LONGER_NAME_BEFORE.test(text.slice(0, m.index!))) continue;
    return m[0];
  }
  return null;
}
