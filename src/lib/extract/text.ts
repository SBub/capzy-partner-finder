import { createHash } from "node:crypto";

/** The one whitespace rule used on both the page text and the quote before comparing them. */
export function normaliseWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** True only when the quote is an exact piece of the page text (whitespace aside). */
export function quoteIsInText(quote: string, pageText: string): boolean {
  const q = normaliseWhitespace(quote);
  if (q.length === 0) return false;
  return normaliseWhitespace(pageText).includes(q);
}

export function sha256(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  pound: "£",
  euro: "€",
  copy: "©",
  reg: "®",
  trade: "™",
  ndash: "–",
  mdash: "\u2014",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  bull: "•",
  middot: "·",
  times: "×",
  raquo: "»",
  laquo: "«",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code =
        body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

const DROP_WITH_CONTENT = [
  "script",
  "style",
  "noscript",
  "svg",
  "template",
  "iframe",
  "select",
  "textarea",
];
const GLUE_TAGS = /<\/?(?:b|i|em|strong|u|small|sup|sub|mark)\b[^>]*>/gi;

/** HTML to plain text. Scripts, styles and hidden markup are dropped; every block starts a new line. */
export function htmlToText(html: string): string {
  let s = html.replace(/<!--[\s\S]*?-->/g, " ");
  for (const tag of DROP_WITH_CONTENT) {
    s = s.replace(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}\\s*>`, "gi"), " ");
    // An opening tag left without its end (the page was cut at the size limit): everything after it is not text.
    s = s.replace(
      new RegExp(
        `<${tag}\\b[^>]*>${tag === "script" || tag === "style" ? "[\\s\\S]*$" : ""}`,
        "gi",
      ),
      " ",
    );
  }
  s = s.replace(GLUE_TAGS, "");
  s = s.replace(
    /<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/header|\/footer|\/nav|\/title|\/ul|\/ol|\/table|\/blockquote)\b[^>]*>/gi,
    "\n",
  );
  s = s.replace(/<[^>]*>/g, " ");
  s = decodeEntities(s);
  return s
    .split("\n")
    .map((line) => normaliseWhitespace(line))
    .filter((line) => line.length > 0)
    .join("\n");
}

export type PageLink = { href: string; text: string };

/** The links of a page, as written (not yet resolved). */
export function extractLinks(html: string): PageLink[] {
  const links: PageLink[] = [];
  const re = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const href = decodeEntities((m[1] ?? m[2] ?? m[3] ?? "").trim());
    if (!href) continue;
    links.push({ href, text: normaliseWhitespace(htmlToText(m[4] ?? "")) });
  }
  return links;
}

/** A page that asks for a password is a login page: we do not read it. */
export function looksLikeLoginPage(html: string): boolean {
  return /<input\b[^>]*\btype\s*=\s*["']?password/i.test(html);
}
