/** The rules that decide whether two records describe the same firm. Pure: no database, no network. */
import { normaliseName, normalisePhone, normalisePostcode } from "./address";

export type Identity = {
  companyNumber?: string | null;
  placeId?: string | null;
  domain?: string | null;
  phone?: string | null;
  name?: string | null;
  postcode?: string | null;
};

export type Signal = "company_number" | "place_id" | "website" | "phone" | "name_postcode";

/** Everything the two records have in common. A missing value on either side never counts as a match. */
export function matchSignals(a: Identity, b: Identity): Signal[] {
  const out: Signal[] = [];
  const same = (x?: string | null, y?: string | null) => !!x && !!y && x === y;
  if (same(a.companyNumber?.toUpperCase(), b.companyNumber?.toUpperCase()))
    out.push("company_number");
  if (same(a.placeId, b.placeId)) out.push("place_id");
  if (same(a.domain?.toLowerCase(), b.domain?.toLowerCase())) out.push("website");
  if (same(normalisePhone(a.phone), normalisePhone(b.phone))) out.push("phone");
  if (
    same(normaliseName(a.name), normaliseName(b.name)) &&
    same(normalisePostcode(a.postcode), normalisePostcode(b.postcode))
  ) {
    out.push("name_postcode");
  }
  return out;
}

/**
 * Same company number or same place ID: surely the same, merge.
 * Two of (website, phone, name + postcode): merge.
 * Exactly one: "possible duplicate", a person decides.
 */
export function decideMatch(signals: Signal[]): "merge" | "possible" | "none" {
  if (signals.includes("company_number") || signals.includes("place_id")) return "merge";
  const soft = signals.filter(
    (s) => s === "website" || s === "phone" || s === "name_postcode",
  ).length;
  return soft >= 2 ? "merge" : soft === 1 ? "possible" : "none";
}

/** Which of these company numbers are written on a page. UK companies must show their number on their website. */
export function companyNumbersIn(pageText: string, numbers: string[]): string[] {
  const text = pageText.toUpperCase();
  return numbers.filter((n) => {
    const num = n.toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(num)) return false;
    return new RegExp(`(^|[^A-Z0-9])${num}([^A-Z0-9]|$)`).test(text);
  });
}

/** Words that say what kind of firm it is, not which firm. They are ignored when two names are compared. */
const FILLER = new Set([
  "ACCOUNTANT",
  "ACCOUNTANTS",
  "ACCOUNTANCY",
  "ACCOUNTING",
  "CHARTERED",
  "CERTIFIED",
  "SERVICES",
  "UK",
]);

/** The words that tell one firm from another. `alsoIgnore`: more words to drop, such as the town a listing adds to its name. */
function distinctiveWords(name: string | null | undefined, alsoIgnore: string[] = []): string[] {
  const ignore = new Set(alsoIgnore.flatMap((w) => normaliseName(w).split(" ")));
  return normaliseName(name)
    .split(" ")
    .filter((w) => w && !FILLER.has(w) && !ignore.has(w));
}

/**
 * How alike two firm names are, after dropping legal endings and filler words:
 * - "same": the distinctive words are equal, or one name is the whole start of the other
 *   and is long enough to be a real name (two words, or one word of 5 letters or more);
 * - "weak": they only share a distinctive word;
 * - "different": nothing in common.
 */
export function compareFirmNames(
  a: string | null | undefined,
  b: string | null | undefined,
  alsoIgnore: string[] = [],
): "same" | "weak" | "different" {
  const x = distinctiveWords(a, alsoIgnore);
  const y = distinctiveWords(b, alsoIgnore);
  if (!x.length || !y.length) return "different";
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  const startsWith = short.every((w, i) => long[i] === w);
  if (startsWith && (short.length === long.length || short.length >= 2 || short[0].length >= 5))
    return "same";
  return short.some((w) => w.length >= 3 && long.includes(w)) ? "weak" : "different";
}
