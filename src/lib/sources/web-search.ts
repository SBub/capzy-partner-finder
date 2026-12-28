/**
 * Web search through OpenRouter's web search plugin. We only want the result addresses.
 * The model in the call gets the query and nothing else; whatever it writes back is thrown away.
 * The addresses are untrusted: they are filtered and then proven on the site itself before anything is saved.
 */
import { SEARCH_SETTINGS as S } from "@/lib/search/settings";
import { fetchJson } from "./http";

export const webSearchKey = () => process.env.OPENROUTER_API_KEY?.trim() ?? "";

/** Searches made and what OpenRouter says they cost, since the last time the caller emptied it. */
export const webSearchCalls = { requests: 0, costUsd: 0 };

type Reply = {
  choices?: { message?: { annotations?: unknown } }[];
  usage?: { cost?: number };
};

/** The http(s) addresses among the reply's citations, in order, without repeats. Everything else in the reply is ignored. */
export function resultUrls(reply: unknown): string[] {
  const annotations = (reply as Reply | null)?.choices?.[0]?.message?.annotations;
  if (!Array.isArray(annotations)) return [];
  const out: string[] = [];
  for (const a of annotations) {
    const citation = a as { type?: unknown; url_citation?: { url?: unknown } } | null;
    const raw = citation?.url_citation?.url;
    if (citation?.type !== "url_citation" || typeof raw !== "string" || raw.length > 2000) continue;
    try {
      const u = new URL(raw);
      if ((u.protocol === "http:" || u.protocol === "https:") && !out.includes(u.href))
        out.push(u.href);
    } catch {
      // not an address
    }
  }
  return out;
}

/** One search, one request. Returns the result addresses, best first. */
export async function webSearch(query: string, deadline?: number): Promise<string[]> {
  const w = S.webSearch;
  webSearchCalls.requests++;
  const res = await fetchJson<Reply>("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${webSearchKey()}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: w.model,
      max_tokens: w.maxOutputTokens,
      messages: [{ role: "user", content: query }],
      plugins: [{ id: "web", engine: w.engine, mode: w.mode, max_results: w.maxResults }],
      usage: { include: true },
    }),
    timeoutMs: w.timeoutMs,
    deadline,
    label: "Web search",
  });
  webSearchCalls.costUsd += Number(res.data?.usage?.cost ?? 0) || 0;
  return resultUrls(res.data);
}
