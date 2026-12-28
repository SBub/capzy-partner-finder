/**
 * Finding a firm's own website from web search results, and proving that a website is the firm's.
 * Pure: no database, no network.
 */
import { companyNameOnPage, companyNumbersOnPage } from "./company-number";

/** "www.Example.co.uk" -> "example.co.uk". */
export const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
};

/** True when the host is the pattern or ends with ".pattern"; a pattern ending in "." matches any ending ("example." = example.com, example.co.uk). */
export function hostMatches(host: string, pattern: string): boolean {
  const p = pattern.toLowerCase();
  if (p.endsWith(".")) return host.startsWith(p) || host.includes(`.${p}`);
  return host === p || host.endsWith(`.${p}`);
}

export type SiteCandidate = {
  domain: string;
  startUrl: string;
  /** Result pages of this site, worth reading too. */ pages: string[];
};

/**
 * The websites worth reading among search results: at most `maxUrls` results are looked at after
 * directories, registers, social networks and the like (the blocklist) are dropped; several results
 * of one site count as one site. Reading always starts at the site's home page.
 */
export function ownSiteCandidates(
  urls: string[],
  blocklist: readonly string[],
  maxUrls: number,
): SiteCandidate[] {
  const out = new Map<string, SiteCandidate>();
  let taken = 0;
  for (const url of urls) {
    const domain = hostOf(url);
    if (!domain || !domain.includes(".") || blocklist.some((p) => hostMatches(domain, p))) continue;
    if (taken++ >= maxUrls) break;
    const u = new URL(url);
    const site = out.get(domain) ?? { domain, startUrl: `${u.protocol}//${u.host}/`, pages: [] };
    if (u.pathname !== "/" && !site.pages.includes(u.href)) site.pages.push(u.href);
    out.set(domain, site);
  }
  return [...out.values()];
}

const nameWords = (name: string) =>
  name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !/^(limited|ltd|llp|plc|and|the)$/.test(w));

/**
 * Best candidates first: a firm's own site usually carries its name in the address, a directory does not.
 * Sites whose address contains more words of the firm's name come first; otherwise the search order stays.
 */
export function rankCandidates(sites: SiteCandidate[], firmName: string): SiteCandidate[] {
  const words = nameWords(firmName);
  const initials = words.map((w) => w[0]).join("");
  const score = (s: SiteCandidate) => {
    const label = s.domain.replace(/[^a-z0-9.]/g, "");
    const first = label.split(".")[0];
    return (
      words.filter((w) => w.length >= 3 && label.includes(w)).length * 2 +
      (initials.length >= 3 && first.startsWith(initials) ? 1 : 0)
    );
  };
  return sites
    .map((s, i) => ({ s, i, n: score(s) }))
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map((x) => x.s);
}

/**
 * Does the site's address carry the firm's name? Every distinctive word of the practice name (generic
 * words like "accounting" and the city do not count) must be inside the host, and at least one of them
 * must be 4 letters or longer. Used only to decide which unreadable site is worth showing to a person.
 */
export function hostCarriesName(
  domain: string,
  firmName: string,
  alsoGeneric: string[] = [],
): boolean {
  const practice = practiceName(firmName, alsoGeneric);
  if (!practice) return false;
  const words = nameWords(practice);
  const label = domain.toLowerCase().replace(/[^a-z0-9.]/g, "");
  return (
    words.length > 0 && words.some((w) => w.length >= 4) && words.every((w) => label.includes(w))
  );
}

/** Pages where a firm prints its address, company number and registered name: contact, about, legal and privacy pages. */
const PROOF_PAGE: [RegExp, number][] = [
  [/contact|find[- ]?us|get[- ]?in[- ]?touch|where[- ]?we[- ]?are|location/i, 5],
  [/legal|privacy|terms|disclaimer|imprint|cookie/i, 4],
  [/about|who[- ]?we[- ]?are/i, 3],
];

/** Up to `limit` more pages of the same site to read for the proof, best first. `links` are the home page's links and the search results. */
export function proofLinks(
  homeUrl: string,
  links: { href: string; text: string }[],
  domain: string,
  limit: number,
): string[] {
  const best = new Map<string, number>();
  for (const link of links) {
    let u: URL;
    try {
      u = new URL(link.href, homeUrl);
    } catch {
      continue;
    }
    if ((u.protocol !== "https:" && u.protocol !== "http:") || hostOf(u.href) !== domain) continue;
    u.hash = "";
    if (u.pathname === "/" || /\.(pdf|jpe?g|png|gif|svg|zip|docx?|xlsx?)$/i.test(u.pathname))
      continue;
    const hay = `${u.pathname} ${link.text}`;
    const points = Math.max(0, ...PROOF_PAGE.filter(([re]) => re.test(hay)).map(([, n]) => n));
    if (points && (best.get(u.href) ?? 0) < points) best.set(u.href, points);
  }
  return [...best.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([href]) => href);
}

/** The postcode as the page writes it ("AB1 2CD", "ab12cd"), with the few words before it, or null. */
export function postcodeOnPage(text: string, postcode: string): string | null {
  const compact = postcode.replace(/\s+/g, "");
  if (compact.length < 5) return null;
  const pattern = `(?<![A-Za-z0-9])${compact.slice(0, -3)}\\s{0,2}${compact.slice(-3)}(?![A-Za-z0-9])`;
  const m = text.match(new RegExp(pattern, "i"));
  if (!m) return null;
  const from = Math.max(0, m.index! - 60);
  const before = text.slice(from, m.index!);
  // Cut in the middle of the text: start at a whole word.
  return (from > 0 && before.includes(" ") ? before.slice(before.indexOf(" ") + 1) : before) + m[0];
}

const LEGAL = /^(limited|ltd\.?|llp|plc)$/i;
/** Words at the end of a registered name that a practice often leaves out on its website. */
const GENERIC_TAIL =
  /^(uk|gb|england|group|holdings?|services?|solutions?|consult(?:ing|ancy|ancies|ants?)|accountants?|accountancy|accounting|bookkeep(?:ing|ers?)|tax|taxation|advisers?|advisors?|advisory|associates?|partners?|chartered|certified|company|co\.?|and|&|the|\(.*\))$/i;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The practice name: the registered name without its legal ending and without generic words at the end
 * ("Example & Sample Accounting UK Limited" -> "Example & Sample"). `alsoGeneric`: the city, which is
 * often part of the registered name only. Null when too little is left to recognise a firm:
 * one short word, or only generic words.
 */
export function practiceName(registeredName: string, alsoGeneric: string[] = []): string | null {
  const extra = new Set(alsoGeneric.flatMap((w) => w.toLowerCase().split(/\s+/)).filter(Boolean));
  const words = registeredName
    .replace(/\(([^)]*)\)/g, " ($1) ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const generic = (w: string) =>
    LEGAL.test(w) || GENERIC_TAIL.test(w) || extra.has(w.toLowerCase().replace(/[()]/g, ""));
  while (words.length && generic(words[words.length - 1])) words.pop();
  const real = words.filter((w) => !/^(&|and|the)$/i.test(w));
  if (!real.length || (real.length === 1 && real[0].replace(/[^A-Za-z0-9]/g, "").length < 4))
    return null;
  return words.join(" ");
}

/** The practice name as a page writes it: same words in the same order, any case; "&" / "and" may differ or be left out. */
export function practiceNameOnPage(
  text: string,
  registeredName: string,
  alsoGeneric: string[] = [],
): string | null {
  const name = practiceName(registeredName, alsoGeneric);
  if (!name) return null;
  const gap = "[.,'’-]?\\s*";
  let pattern = "";
  for (const w of name.split(/\s+/)) {
    if (/^(&|and)$/i.test(w)) pattern += `(?:(?:&|and|\\+)${gap})?`;
    else pattern += `${esc(w.replace(/[.,]+$/, ""))}${gap}`;
  }
  const m = text.match(
    new RegExp(`(?<![A-Za-z0-9])${pattern.slice(0, -gap.length)}(?![A-Za-z0-9])`, "i"),
  );
  return m ? m[0] : null;
}

export type ProofPage = { url: string; text: string };
export type Evidence = {
  key: "web.company_number" | "web.company_name_match" | "web.postcode_match";
  value: string;
  quote: string;
  page: ProofPage;
};
export type Proof = {
  kind: "company_number" | "postcode_and_name" | "full_name";
  evidence: Evidence[];
};

/**
 * Is this website the firm's own? Only what the site's pages print counts:
 *  (a) the firm's company number, or
 *  (b) the firm's registered postcode AND its name as a phrase (legal ending not needed); the name may be
 *      the practice name, that is the registered name without generic words at its end (see `practiceName`), or
 *  (c) its full registered name with the legal ending.
 * A site that prints some OTHER company's number and not this one is never accepted: it belongs to that company.
 * Returns the proof with the exact quotes, or null.
 */
export function proveSite(
  pages: ProofPage[],
  firm: { name: string; company_number: string; postcode: string | null },
  alsoGeneric: string[] = [],
): Proof | null {
  const first = <T>(
    find: (p: ProofPage) => T | null | undefined,
  ): { page: ProofPage; hit: T } | null => {
    for (const page of pages) {
      const hit = find(page);
      if (hit) return { page, hit };
    }
    return null;
  };
  const number = first((p) =>
    companyNumbersOnPage(p.text).find((n) => n.number === firm.company_number.toUpperCase()),
  );
  const name = first((p) => companyNameOnPage(p.text, firm.name));
  const nameFact = (n: { page: ProofPage; hit: string }): Evidence => ({
    key: "web.company_name_match",
    value: firm.name,
    quote: n.hit,
    page: n.page,
  });
  if (number) {
    return {
      kind: "company_number",
      evidence: [
        {
          key: "web.company_number",
          value: number.hit.number,
          quote: number.hit.quote,
          page: number.page,
        },
        ...(name ? [nameFact(name)] : []),
      ],
    };
  }
  if (pages.some((p) => companyNumbersOnPage(p.text).length > 0)) return null;
  const postcode = firm.postcode ? first((p) => postcodeOnPage(p.text, firm.postcode!)) : null;
  // With the registered postcode on the site, the shorter practice name is enough; never without the postcode.
  const shown = postcode
    ? (name ?? first((p) => practiceNameOnPage(p.text, firm.name, alsoGeneric)))
    : null;
  if (postcode && shown) {
    return {
      kind: "postcode_and_name",
      evidence: [
        {
          key: "web.postcode_match",
          value: firm.postcode!,
          quote: postcode.hit,
          page: postcode.page,
        },
        nameFact(shown),
      ],
    };
  }
  const full = first((p) => companyNameOnPage(p.text, firm.name, "full_legal_name"));
  return full ? { kind: "full_name", evidence: [nameFact(full)] } : null;
}
