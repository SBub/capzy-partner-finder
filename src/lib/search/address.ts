/** Pure helpers that make addresses, names, phones and websites comparable. */

/** "ab12cd" -> "AB1 2CD". Null when it does not look like a UK postcode. */
export function normalisePostcode(raw: string | null | undefined): string | null {
  const s = (raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}$/.test(s)) return null;
  return `${s.slice(0, -3)} ${s.slice(-3)}`;
}

const SUB_BUILDING = /\b(SUITE|OFFICE|ROOM|FLAT|APARTMENT|APT|STUDIO)\s+[A-Z0-9]+\b/g;
const FLOOR =
  /\b((GROUND|FIRST|SECOND|THIRD|FOURTH|FIFTH|TOP|LOWER|UPPER|\d+(ST|ND|RD|TH))\s+FLOOR|FLOOR\s+\d+)\b/g;

/**
 * The part of an address that names the building: the street number, the unit, or the building name.
 *   "Suite 3, 12 Example Street"            -> "12"      (rooms and floors inside a building are ignored)
 *   "C/O Example Accounting, 12 Example St" -> "12"      ("care of" names are ignored)
 *   "Unit 4, Example Business Park"         -> "UNIT 4"  (units are separate businesses)
 *   "Example House, Example Lane"           -> "EXAMPLE HOUSE"
 * Empty when nothing usable is left.
 */
export function buildingPart(line1: string | null | undefined, line2?: string | null): string {
  const segments = [line1, line2]
    .filter(Boolean)
    .join(",")
    .toUpperCase()
    .split(",")
    .map((seg) => {
      let s = seg.trim();
      // "C/O NAME 12 EXAMPLE STREET" keeps "12 EXAMPLE STREET"; "C/O NAME" disappears.
      if (/^(C\/O|CARE OF)\b/.test(s)) s = /\d/.test(s) ? s.slice(s.search(/\d/)) : "";
      return s
        .replace(SUB_BUILDING, " ")
        .replace(FLOOR, " ")
        .replace(/[^A-Z0-9 -]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    })
    .filter(Boolean);
  const all = segments.join(" ");
  const unit = all.match(/\bUNIT\s+([A-Z]?\d+[A-Z]?|[A-Z])\b/);
  if (unit) return `UNIT ${unit[1]}`;
  const number = all.match(/\b(\d+[A-Z]?)(\s*-\s*\d+[A-Z]?)?\b/);
  if (number) return number[1];
  return (segments[0] ?? "").replace(/-/g, " ").replace(/\s+/g, " ").trim();
}

export type AddressLines = {
  address_line_1?: string | null;
  address_line_2?: string | null;
  postal_code?: string | null;
};

/** Postcode plus building, e.g. "AB1 2CD|12". Null without a valid postcode or without a building part. */
export function addressKey(a: AddressLines | null | undefined): string | null {
  const postcode = normalisePostcode(a?.postal_code);
  const building = buildingPart(a?.address_line_1, a?.address_line_2);
  return postcode && building ? `${postcode}|${building}` : null;
}

const NAME_NOISE = new Set(["LIMITED", "LTD", "LLP", "PLC", "THE", "AND", "CO", "COMPANY"]);

/** "Example Accounting & Co. Ltd" -> "EXAMPLE ACCOUNTING" */
export function normaliseName(name: string | null | undefined): string {
  return (name ?? "")
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/['’.]/g, "")
    .replace(/[^A-Z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w && !NAME_NOISE.has(w))
    .join(" ");
}

/** Sites many businesses share. A page there is not "the firm's own website" and proves nothing about a match. */
const SHARED_SITE_DOMAINS = [
  "facebook.com",
  "instagram.com",
  "linkedin.com",
  "twitter.com",
  "x.com",
  "youtube.com",
  "tiktok.com",
  "linktr.ee",
  "google.com",
  "business.site",
  "wixsite.com",
  "wordpress.com",
  "yell.com",
];

/** "https://www.example-accounting.test/contact" -> "example-accounting.test". Null for shared sites. */
export function domainOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname
      .toLowerCase()
      .replace(/^www\./, "");
    if (!host.includes(".")) return null;
    if (SHARED_SITE_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) return null;
    return host;
  } catch {
    return null;
  }
}

/** "+44 1234 567890" and "01234 567890" -> "01234567890" */
export function normalisePhone(phone: string | null | undefined): string | null {
  let d = (phone ?? "").replace(/[^\d+]/g, "");
  if (d.startsWith("+44")) d = `0${d.slice(3)}`;
  else if (d.startsWith("0044")) d = `0${d.slice(4)}`;
  d = d.replace(/\D/g, "");
  return d.length >= 10 ? d : null;
}
