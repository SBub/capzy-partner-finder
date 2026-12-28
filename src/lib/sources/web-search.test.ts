import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resultUrls, webSearch, webSearchCalls, webSearchKey } from "./web-search";

const citation = (url: unknown) => ({ type: "url_citation", url_citation: { url } });
const reply = (annotations: unknown, cost?: unknown) => ({
  choices: [{ message: { content: "ignored text", annotations } }],
  usage: { cost },
});

let sent: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
function searchAnswers(body: unknown) {
  sent = [];
  vi.stubGlobal(
    "fetch",
    async (url: string, init: { headers: Record<string, string>; body: string }) => {
      sent.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  );
}

beforeEach(() => {
  vi.stubEnv("OPENROUTER_API_KEY", " made-up-key ");
  webSearchCalls.requests = webSearchCalls.costUsd = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  webSearchCalls.requests = webSearchCalls.costUsd = 0;
});

describe("the addresses a web search returns", () => {
  it("are the cited web addresses, in order, each once", () => {
    const urls = resultUrls(
      reply([
        citation("https://one.example/a"),
        citation("http://two.example"),
        citation("https://one.example/a"),
      ]),
    );
    expect(urls).toEqual(["https://one.example/a", "http://two.example/"]);
  });

  it("anything that is not a plain web address is dropped", () => {
    const junk = [
      citation("javascript:alert(1)"),
      citation("ftp://files.example/x"),
      citation("not an address"),
      citation(7),
      citation(null),
      citation(`https://long.example/${"a".repeat(2000)}`),
      { type: "file", url_citation: { url: "https://wrong-type.example/" } },
      null,
      "text",
    ];
    expect(resultUrls(reply([...junk, citation("https://kept.example/")]))).toEqual([
      "https://kept.example/",
    ]);
  });

  it("a reply without citations, or no reply at all, is an empty list", () => {
    for (const odd of [
      null,
      undefined,
      {},
      { choices: [] },
      reply("text"),
      reply(undefined),
      "text",
    ])
      expect(resultUrls(odd)).toEqual([]);
  });
});

describe("one web search", () => {
  it("sends only the query, with the trimmed key, and returns the addresses", async () => {
    searchAnswers(reply([citation("https://made-up-firm.example/")], 0.001));
    expect(await webSearch("Made-Up Firm ZZ1 1ZZ")).toEqual(["https://made-up-firm.example/"]);
    expect(webSearchKey()).toBe("made-up-key");
    expect(sent[0].headers.Authorization).toBe("Bearer made-up-key");
    expect(sent[0].body.messages).toEqual([{ role: "user", content: "Made-Up Firm ZZ1 1ZZ" }]);
  });

  it("counts each search and adds up what it cost; a missing or odd cost adds nothing", async () => {
    searchAnswers(reply([], 0.001));
    await webSearch("one");
    await webSearch("two");
    searchAnswers(reply([], "not a number"));
    await webSearch("three");
    searchAnswers({});
    await webSearch("four");
    expect(webSearchCalls.requests).toBe(4);
    expect(webSearchCalls.costUsd).toBeCloseTo(0.002, 9);
  });
});
