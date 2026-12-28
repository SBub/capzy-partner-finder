import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PrepTable, safeUrl } from "@/components/Facts";
import { FACT, type FactKey, type FactRow } from "@/lib/facts";

const FIRM = "11111111-1111-4111-8111-111111111111";
const fact = (key: FactKey, value: unknown, more: Partial<FactRow> = {}): FactRow => ({
  id: `fact-${key}`,
  firm_id: FIRM,
  key,
  status: "found",
  value,
  is_estimate: false,
  source: "companies_house",
  source_url: "https://register.example/company/00000000",
  quote: null,
  page_snapshot_id: null,
  fetched_at: "2030-02-03T10:00:00Z",
  superseded_at: null,
  removed_at: null,
  removed_reason: null,
  ...more,
});
const website = { origin: "https://firm.example", readAt: "2030-02-03T10:00:00Z", pages: 3 };
const prep = (
  facts: FactRow[],
  more: {
    onCompaniesHouse?: boolean;
    website?: typeof website | null;
    reason?: string | null;
    contact?: ReactNode;
  } = {},
) =>
  renderToStaticMarkup(
    createElement(PrepTable, {
      facts,
      firmId: FIRM,
      onCompaniesHouse: true,
      website,
      reason: null,
      contact: null,
      ...more,
    }),
  );
/** The text of the page without its tags, so a sentence can be looked for whatever wraps it. */
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");

describe("a link we are willing to show", () => {
  it("accepts http and https addresses", () => {
    expect(safeUrl("https://firm.example/about")).toBe("https://firm.example/about");
    expect(safeUrl("http://firm.example")).toBe("http://firm.example/");
  });

  it("refuses anything else, so a saved address can never run code or open a local file", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,hello",
      "file:///etc/hosts",
      "mailto:someone@firm.example",
      "firm.example",
      "",
      null,
      undefined,
    ]) {
      expect(safeUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe("the Prep tab: every fact with its source", () => {
  it("shows a found fact with its value, its source link and the day it was read", () => {
    const html = prep([fact(FACT.chStatus, { status: "active", type: "ltd" })]);
    expect(words(html)).toContain("Companies House status active (ltd)");
    expect(html).toContain('href="https://register.example/company/00000000"');
    expect(words(html)).toContain("Companies House , read 3 Feb 2030");
  });

  it("does not show a found fact as a fact when its source link is missing or unsafe", () => {
    for (const source_url of [null, "javascript:alert(1)"]) {
      const text = words(
        prep([fact(FACT.chStatus, { status: "active", type: "ltd" }, { source_url })]),
      );
      expect(text).not.toContain("active (ltd)");
      expect(text).toContain("Companies House status not found");
    }
  });

  it("tells a fact we looked for and did not find from one we have not looked for", () => {
    const text = words(prep([fact(FACT.chIncorporatedOn, null, { status: "not_found" })]));
    expect(text).toContain(
      "Company formed on not found Source: Looked for on 3 Feb 2030, nothing found.",
    );
    expect(text).toContain("Business type codes not found Source: Not looked for yet.");
  });

  it("leaves the Companies House rows out for a firm that is not on Companies House", () => {
    const text = words(prep([], { onCompaniesHouse: false }));
    expect(text).not.toContain("Companies House status");
    expect(text).not.toContain("Active officers");
    expect(text).toContain("How we judged its size");
  });

  it("leaves the website facts out when no page of a website was read, and says why", () => {
    const text = words(prep([], { website: null }));
    expect(text).toContain("No website read");
    expect(text).toContain("No page of a website was read, so nothing below comes from one.");
    expect(text).not.toContain("From its website");
    expect(text).not.toContain("Professional body");
  });

  it("names the website and how many pages were read", () => {
    const text = words(prep([]));
    expect(text).toContain("firm.example");
    expect(text).toContain("Read by us on 3 Feb 2030, 3 pages.");
    expect(words(prep([], { website: { ...website, pages: 1 } }))).toContain("1 page.");
  });

  it("marks estimates as estimates, and says once per section how they are counted", () => {
    const html = prep([
      fact(
        FACT.estClientsInSectors,
        { total: 42, bySector: { retail: 30, construction: 12, hospitality: 0 } },
        { is_estimate: true, source: "derived" },
      ),
      fact(FACT.estClients, 77, { is_estimate: true, source: "derived" }),
    ]);
    const text = words(html);
    expect(text).toContain("42");
    expect(text).toContain("Retail 30 · Construction 12");
    expect(text).not.toContain("Hospitality");
    expect(html.match(/>estimate</g)).toHaveLength(2);
    expect(
      text.match(/Estimates are counted from public addresses and are not exact\./g),
    ).toHaveLength(1);
  });

  it("says no estimate, not not found, when a client estimate is missing", () => {
    const text = words(prep([]));
    expect(text).toContain("Clients in Capzy's sectors estimate no estimate");
  });

  it("shows a website fact with the exact words it came from", () => {
    const html = prep([
      fact(FACT.webBody, "ACCA", {
        source: "website",
        source_url: "https://firm.example/about",
        quote: "We are a made-up member firm",
      }),
    ]);
    expect(words(html)).toContain("Professional body ACCA");
    expect(html).toContain("We are a made-up member firm");
  });

  it("never says a firm has no finance offer, only that none was found on its website", () => {
    const text = words(
      prep([
        fact(FACT.webFinanceOffer, false, {
          source: "website",
          source_url: "https://firm.example",
        }),
      ]),
    );
    expect(text).toContain("No finance offer found on the website");
  });

  it("shows people by name and role only", () => {
    const text = words(
      prep([
        fact(FACT.chOfficers, [
          {
            name: "EXAMPLE, Sam",
            role: "managing-director",
            born: "1970-01",
            home: "1 Made-up Road",
          },
        ]),
      ]),
    );
    expect(text).toContain("EXAMPLE, Sam, managing director");
    expect(text).not.toContain("1970");
    expect(text).not.toContain("Made-up Road");
  });

  it("shows a likely website that could not be read as a lead to check, never as the website", () => {
    const html = prep(
      [
        fact(FACT.webUnreadSite, "https://unread.example", {
          source: "website",
          source_url: "https://unread.example",
        }),
      ],
      { website: null },
    );
    const text = words(html);
    expect(text).toContain("Likely website (not read) unread.example");
    expect(text).toContain("Nothing on it was read.");
    expect(text).toContain("No website read");
  });

  it("shows why this firm is in the list when the list gave a reason", () => {
    expect(words(prep([], { reason: "42 estimated clients in our sectors" }))).toContain(
      "Why this firm 42 estimated clients in our sectors",
    );
    expect(words(prep([]))).not.toContain("Why this firm");
  });
});
