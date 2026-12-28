import { afterEach, describe, expect, it, vi } from "vitest";
import { SEARCH_SETTINGS } from "@/lib/search/settings";
import { htmlToText, readPageText } from "./site";

afterEach(() => vi.unstubAllGlobals());

describe("a page as plain text", () => {
  it("drops tags, scripts and styles, and keeps the words apart", () => {
    const html = `<html><head><style>p { color: red }</style><script>var hidden = "TEST0001";</script></head>
      <body><p>Made-Up&nbsp;Firm</p><div>Company&#160;number<b>TEST0002</b></div></body></html>`;
    expect(htmlToText(html)).toBe("Made-Up Firm Company number TEST0002");
  });

  it("a script written in capitals or over several lines is dropped too", () => {
    expect(htmlToText("before<SCRIPT type='x'>\nsecret\n</SCRIPT>after")).toBe("before after");
  });

  it("an empty page is empty text", () => {
    expect(htmlToText("")).toBe("");
    expect(htmlToText("<div> \n </div>")).toBe("");
  });
});

describe("reading one page for its text", () => {
  const page = (html: string, status = 200) => vi.fn(async () => new Response(html, { status }));

  it("returns the visible text", async () => {
    const fetch = page("<p>Registered in England: <b>TEST0001</b></p>");
    vi.stubGlobal("fetch", fetch);
    expect(await readPageText("https://made-up-firm.example/")).toBe(
      "Registered in England: TEST0001",
    );
  });

  it("only web addresses are fetched: anything else is empty and nothing is asked", async () => {
    const fetch = page("<p>text</p>");
    vi.stubGlobal("fetch", fetch);
    for (const bad of [
      "file:///etc/hosts",
      "ftp://files.example/a",
      "javascript:alert(1)",
      "not an address",
      "",
    ])
      expect(await readPageText(bad)).toBe("");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("an error page, a page without a body, or a site that does not answer is empty text, never an error", async () => {
    vi.stubGlobal("fetch", page("<p>Not here</p>", 404));
    expect(await readPageText("https://made-up-firm.example/")).toBe("");
    vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
    expect(await readPageText("https://made-up-firm.example/")).toBe("");
    vi.stubGlobal("fetch", async () => {
      throw new Error("made-up network failure");
    });
    expect(await readPageText("https://made-up-firm.example/")).toBe("");
  });

  it("stops reading a very long page at the size limit", async () => {
    const piece = new TextEncoder().encode("word ".repeat(20_000)); // 100 000 bytes
    let pieces = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pieces += 1;
        if (pieces > 50) controller.close();
        else controller.enqueue(piece);
      },
    });
    vi.stubGlobal("fetch", async () => new Response(endless, { status: 200 }));
    const text = await readPageText("https://made-up-firm.example/");
    const limit = SEARCH_SETTINGS.siteCheck.maxBytes;
    expect(text.length).toBeGreaterThanOrEqual(limit - 1);
    expect(text.length).toBeLessThan(limit + piece.length);
  });
});
