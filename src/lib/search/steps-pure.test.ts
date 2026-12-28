import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChCompany } from "@/lib/sources/companies-house";
import { SEARCH_SETTINGS } from "./settings";
import { STEPS, companyFitsSite, readCandidate, withoutLegalEnding } from "./steps";

afterEach(() => vi.unstubAllGlobals());

describe("the steps of a search", () => {
  it("run in this order: firms first, then people, the estimate, listings, websites, and joining last", () => {
    expect(STEPS.map(([name]) => name)).toEqual([
      "start",
      "companies_house",
      "people",
      "clients",
      "dormant_check",
      "google_places",
      "find_websites",
      "websites",
      "link",
    ]);
  });
});

describe("the name used in a web search", () => {
  it("is the registered name without its legal ending", () => {
    expect(withoutLegalEnding("MADE UP ACCOUNTING LIMITED")).toBe("MADE UP ACCOUNTING");
    expect(withoutLegalEnding("Made Up Accounting Ltd.")).toBe("Made Up Accounting");
    expect(withoutLegalEnding("Made Up & Sample LLP")).toBe("Made Up & Sample");
    expect(withoutLegalEnding("  Made   Up   plc ")).toBe("Made Up");
  });

  it("leaves a word alone that only contains the letters of an ending", () => {
    expect(withoutLegalEnding("UNLIMITED LTDX ADVISERS")).toBe("UNLIMITED LTDX ADVISERS");
  });
});

describe("is the company behind a number really the firm behind the website?", () => {
  const company = (o: Partial<ChCompany> = {}): ChCompany => ({
    company_name: "MADE UP BUILDERS LIMITED",
    company_number: "TEST0001",
    company_status: "active",
    company_type: "ltd",
    sic_codes: ["00001"],
    ...o,
  });

  it("yes for an accounting company, whatever the pages say", () => {
    expect(
      companyFitsSite(company({ sic_codes: ["00001", SEARCH_SETTINGS.accountingSic[1]] }), ""),
    ).toBe(true);
  });

  it("yes when the pages write its registered name", () => {
    expect(
      companyFitsSite(company(), "Welcome. Made Up Builders Ltd is registered in England."),
    ).toBe(true);
  });

  it("no when only the number could have matched: the name is not on the pages", () => {
    expect(companyFitsSite(company(), "Our client Other Invented Builders won an award.")).toBe(
      false,
    );
    expect(companyFitsSite(company({ sic_codes: undefined }), "")).toBe(false);
  });

  it("no when the name is only part of a longer word on the page", () => {
    expect(
      companyFitsSite(company({ company_name: "SAMPLE WORKS LIMITED" }), "the unsample workshop"),
    ).toBe(false);
  });

  it("a very short name proves nothing, even when the page has it", () => {
    expect(companyFitsSite(company({ company_name: "AB LIMITED" }), "ab")).toBe(false);
  });
});

describe("reading a candidate website for the proof", () => {
  const site = {
    domain: "made-up-firm.example",
    startUrl: "https://made-up-firm.example/",
    pages: [] as string[],
  };
  type Page = { status?: number; body?: string; type?: string };
  const website = (pages: Record<string, Page | Error>) => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const path = new URL(String(url)).pathname;
      asked.push(path);
      const page = pages[path] ?? { status: 404, body: "not here" };
      if (page instanceof Error) throw page;
      return new Response(page.body ?? "", {
        status: page.status ?? 200,
        headers: { "content-type": page.type ?? "text/html" },
      });
    });
    return asked;
  };

  it("reads the home page and the contact page it links to, each text once", async () => {
    const asked = website({
      "/": {
        body: `<p>Made Up Firm</p><a href="/contact">Contact us</a><a href="/contact-us">Contact</a>`,
      },
      "/contact": { body: "<p>Company number TEST0001</p>" },
      "/contact-us": { body: "<p>Company number TEST0001</p>" },
    });
    const read = await readCandidate(site);
    expect(read.refused).toBe(false);
    expect(read.pages.map((p) => p.text)).toEqual([
      "Made Up Firm\nContact us Contact",
      "Company number TEST0001",
    ]);
    expect(read.pages[0].url).toBe("https://made-up-firm.example/");
    expect(asked[0]).toBe("/robots.txt");
  });

  it("a site whose robots.txt says no is not read, and counts as a refusal", async () => {
    const asked = website({
      "/robots.txt": { body: "User-agent: *\nDisallow: /", type: "text/plain" },
      "/": { body: "<p>Made Up Firm</p>" },
    });
    expect(await readCandidate(site)).toEqual({ pages: [], refused: true });
    expect(asked).toEqual(["/robots.txt"]);
  });

  it("an answer like 403 is a refusal; a missing page or a site that does not answer is not", async () => {
    website({ "/": { status: 403, body: "no" } });
    expect(await readCandidate(site)).toEqual({ pages: [], refused: true });
    website({ "/": { status: 404, body: "no" } });
    expect(await readCandidate(site)).toEqual({ pages: [], refused: false });
    website({ "/": new Error("made-up network failure") });
    expect(await readCandidate(site)).toEqual({ pages: [], refused: false });
  });

  it("a site that does not answer at all, robots.txt included, is not a refusal", async () => {
    website({
      "/robots.txt": new Error("made-up network failure"),
      "/": new Error("made-up network failure"),
    });
    expect(await readCandidate(site)).toEqual({ pages: [], refused: false });
  });

  it("a server error is not a refusal, on the page or on robots.txt: the site may only be down", async () => {
    for (const status of [500, 502, 503, 504]) {
      website({ "/": { status, body: "down" } });
      expect(await readCandidate(site), `page ${status}`).toEqual({ pages: [], refused: false });
      website({ "/robots.txt": { status, body: "down" }, "/": { body: "<p>Made Up Firm</p>" } });
      expect(await readCandidate(site), `robots ${status}`).toEqual({ pages: [], refused: false });
    }
  });

  it("a challenge is a refusal: 401, 403, 406 and 429", async () => {
    for (const status of [401, 403, 406, 429]) {
      website({ "/": { status, body: "no" } });
      expect(await readCandidate(site), String(status)).toEqual({ pages: [], refused: true });
    }
  });

  it("never follows the site to another host", async () => {
    const asked = website({
      "/": { body: `<a href="https://elsewhere.example/contact">Contact</a><p>Made Up Firm</p>` },
    });
    const read = await readCandidate(site);
    expect(read.pages).toHaveLength(1);
    expect(asked).toEqual(["/robots.txt", "/"]);
  });
});
