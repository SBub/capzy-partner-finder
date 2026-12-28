/** Reads one public web page as plain text. Used to look for a company number on a firm's home page. */
import { SEARCH_SETTINGS } from "@/lib/search/settings";

/** The visible text of the page, or "" when it cannot be read. Nothing is saved. */
export async function readPageText(url: string): Promise<string> {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    const res = await fetch(u, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; research-fetcher/1.0)",
        Accept: "text/html",
      },
      signal: AbortSignal.timeout(SEARCH_SETTINGS.siteCheck.timeoutMs),
    });
    if (!res.ok || !res.body) return "";
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    while (size < SEARCH_SETTINGS.siteCheck.maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      parts.push(value);
      size += value.length;
    }
    await reader.cancel().catch(() => {});
    return htmlToText(Buffer.concat(parts).toString("utf8"));
  } catch {
    return "";
  }
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
