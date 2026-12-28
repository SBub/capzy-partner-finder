import { EXTRACT_SETTINGS } from "./settings";
import { isPathAllowed, parseRobots } from "./robots";
import { extractLinks, htmlToText, looksLikeLoginPage, type PageLink } from "./text";

export type FetchedPage = { url: string; text: string };
export type SiteResult = { ok: true; pages: FetchedPage[] } | { ok: false; reason: string };
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** "www.example.test" and "example.test" are the same site; a sub-site of the domain also counts. */
export function isSameDomain(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, "");
  const base = domain.toLowerCase().replace(/^www\./, "");
  return host === base || host.endsWith(`.${base}`);
}

/** We only read public websites: never a machine name or a bare network address. */
export function isPublicHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (!h.includes(".")) return false;
  if (/^[\d.]+$/.test(h) || h.includes(":") || h.startsWith("[")) return false;
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  )
    return false;
  return true;
}

const LOGIN_PATH =
  /(log-?in|sign-?in|sign-?up|register|account|portal|admin|auth|password|checkout|cart|basket)/i;
const NOT_A_PAGE =
  /\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|pptx?|mp4|mp3|ics|xml|json|css|js)$/i;

/** Pages most likely to answer the fixed questions. A higher number is read first. */
const WANTED: { pattern: RegExp; points: number }[] = [
  { pattern: /\b(about|who[- ]we[- ]are|our[- ]story|our[- ]firm)\b/i, points: 5 },
  { pattern: /\b(team|people|meet|staff|partners|directors|leadership|founders?)\b/i, points: 5 },
  {
    pattern: /\b(sectors?|industr(y|ies)|specialis|specializ|who[- ]we[- ]help|clients)\b/i,
    points: 4,
  },
  { pattern: /\b(services?|what[- ]we[- ]do)\b/i, points: 3 },
];

function scoreLink(url: URL, text: string): number {
  const haystack = `${decodeURIComponent(url.pathname).replace(/[/_]/g, " ")} ${text}`;
  let score = 0;
  for (const w of WANTED) if (w.pattern.test(haystack)) score += w.points;
  // "Management" alone names the people who run the firm; inside a longer title it is usually a service.
  if (/^management$/i.test(text.trim())) score += 5;
  // Prefer the short "main" page of a topic over deep pages.
  return score === 0 ? 0 : score * 10 - url.pathname.split("/").filter(Boolean).length;
}

/** Up to `limit` further pages of the same site, best first, always in the same order for the same page. */
export function chooseExtraPages(
  homeUrl: string,
  links: PageLink[],
  domain: string,
  limit: number,
): string[] {
  const home = new URL(homeUrl);
  const best = new Map<string, number>();
  for (const link of links) {
    let url: URL;
    try {
      url = new URL(link.href, home);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    if (!isSameDomain(url.hostname, domain) || !isPublicHostname(url.hostname)) continue;
    if (LOGIN_PATH.test(url.pathname) || NOT_A_PAGE.test(url.pathname)) continue;
    url.hash = "";
    url.search = "";
    const key = url.toString();
    if (key.replace(/\/$/, "") === `${home.origin}${home.pathname}`.replace(/\/$/, "")) continue;
    const score = scoreLink(url, link.text);
    if (score > 0 && score > (best.get(key) ?? 0)) best.set(key, score);
  }
  return [...best.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, limit)
    .map(([url]) => url);
}

async function readLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return (await res.text()).slice(0, maxBytes);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < maxBytes) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    const room = maxBytes - total;
    chunks.push(value.length > room ? value.subarray(0, room) : value);
    total += Math.min(value.length, room);
  }
  await reader.cancel().catch(() => undefined);
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

type Got =
  | { ok: true; url: string; status: number; body: string; contentType: string }
  | { ok: false; reason: string };

/** One GET with our user agent, a timeout, a size limit, and redirects followed only inside the same site. */
async function politeGet(startUrl: string, domain: string, fetchImpl: FetchLike): Promise<Got> {
  let url = startUrl;
  for (let hop = 0; hop <= EXTRACT_SETTINGS.maxRedirects; hop++) {
    const parsed = new URL(url);
    if (!isSameDomain(parsed.hostname, domain) || !isPublicHostname(parsed.hostname)) {
      return { ok: false, reason: "the link leads outside the firm's own website" };
    }
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "GET",
        redirect: "manual",
        headers: { "user-agent": EXTRACT_SETTINGS.userAgent, accept: "text/html,text/plain;q=0.9" },
        signal: AbortSignal.timeout(EXTRACT_SETTINGS.fetchTimeoutMs),
      });
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      return {
        ok: false,
        reason:
          name === "TimeoutError" || name === "AbortError" ? "timed out" : "could not connect",
      };
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) return { ok: false, reason: `redirect without a target (${res.status})` };
      url = new URL(location, url).toString();
      continue;
    }
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    try {
      const body = await readLimited(res, EXTRACT_SETTINGS.maxPageBytes);
      return { ok: true, url, status: res.status, body, contentType };
    } catch {
      return { ok: false, reason: "the page could not be read to the end" };
    }
  }
  return { ok: false, reason: "too many redirects" };
}

/**
 * May this address be read? `unreachable` is true when robots.txt could not be fetched at all (no
 * answer, a timeout, a server error): nothing is read then either, but the site did not say no.
 */
type RobotsCheck = ((url: string) => boolean) & { unreachable?: boolean };

/** The site said no in its robots.txt. */
export const ROBOTS_SAYS_NO = "robots.txt does not allow reading this page";
/** The site's robots.txt could not be fetched, so nothing was read. Not a refusal: the site may be down. */
export const ROBOTS_UNREACHABLE = "robots.txt could not be fetched, so the page was not read";

const nothingAllowedBecauseUnreachable = (): RobotsCheck =>
  Object.assign(() => false, { unreachable: true });

/** Reads robots.txt of one origin. Missing file = everything allowed. Unreachable or broken = nothing allowed. */
async function loadRobots(
  origin: string,
  domain: string,
  fetchImpl: FetchLike,
): Promise<RobotsCheck> {
  const got = await politeGet(`${origin}/robots.txt`, domain, fetchImpl);
  if (!got.ok) return nothingAllowedBecauseUnreachable();
  if (got.status >= 400 && got.status < 500) return () => true;
  if (got.status !== 200) return nothingAllowedBecauseUnreachable();
  const rules = parseRobots(got.body, EXTRACT_SETTINGS.robotsAgentToken);
  return (url) => {
    const u = new URL(url);
    return isPathAllowed(rules, `${u.pathname}${u.search}`);
  };
}

/** Reads one page as plain text, after asking robots.txt. Used for the first read and for re-checking a source link. */
export async function fetchPageText(
  url: string,
  domain: string,
  fetchImpl: FetchLike = fetch,
  robotsCache: Map<string, RobotsCheck> = new Map(),
): Promise<{ ok: true; url: string; text: string; html: string } | { ok: false; reason: string }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: "not a valid web address" };
  }
  if (!isSameDomain(parsed.hostname, domain) || !isPublicHostname(parsed.hostname)) {
    return { ok: false, reason: "not on the firm's own website" };
  }
  let allowed = robotsCache.get(parsed.origin);
  if (!allowed) {
    allowed = await loadRobots(parsed.origin, domain, fetchImpl);
    robotsCache.set(parsed.origin, allowed);
  }
  if (!allowed(url))
    return { ok: false, reason: allowed.unreachable ? ROBOTS_UNREACHABLE : ROBOTS_SAYS_NO };

  const got = await politeGet(url, domain, fetchImpl);
  if (!got.ok) return got;
  if (got.status !== 200)
    return { ok: false, reason: `the website answered with status ${got.status}` };
  if (got.contentType && !/text\/html|text\/plain|application\/xhtml/.test(got.contentType)) {
    return { ok: false, reason: "not a web page" };
  }
  // A redirect may have moved us to another host of the same site: ask its robots.txt too.
  const finalOrigin = new URL(got.url).origin;
  if (finalOrigin !== parsed.origin) {
    let finalAllowed = robotsCache.get(finalOrigin);
    if (!finalAllowed) {
      finalAllowed = await loadRobots(finalOrigin, domain, fetchImpl);
      robotsCache.set(finalOrigin, finalAllowed);
    }
    if (!finalAllowed(got.url))
      return { ok: false, reason: finalAllowed.unreachable ? ROBOTS_UNREACHABLE : ROBOTS_SAYS_NO };
  }
  if (looksLikeLoginPage(got.body)) return { ok: false, reason: "this is a login page" };
  const text = htmlToText(got.body).slice(0, EXTRACT_SETTINGS.maxPageTextChars);
  return { ok: true, url: got.url, text, html: got.body };
}

/** The home page and up to 3 more pages of the same site. Fails only when the home page cannot be read. */
export async function fetchSitePages(
  startUrl: string,
  domain: string,
  fetchImpl: FetchLike = fetch,
): Promise<SiteResult> {
  const robotsCache = new Map<string, RobotsCheck>();
  const home = await fetchPageText(startUrl, domain, fetchImpl, robotsCache);
  if (!home.ok) return { ok: false, reason: `website could not be read: ${home.reason}` };
  if (home.text.length === 0)
    return { ok: false, reason: "website could not be read: the home page has no readable text" };

  const pages: FetchedPage[] = [{ url: home.url, text: home.text }];
  const seen = new Set([home.text]);
  const extra = chooseExtraPages(
    home.url,
    extractLinks(home.html),
    domain,
    EXTRACT_SETTINGS.maxExtraPages,
  );
  for (const url of extra) {
    const page = await fetchPageText(url, domain, fetchImpl, robotsCache);
    if (!page.ok || page.text.length === 0 || seen.has(page.text)) continue;
    seen.add(page.text);
    pages.push({ url: page.url, text: page.text });
  }
  return { ok: true, pages };
}
