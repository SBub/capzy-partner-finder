import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SearchRunView } from "@/lib/contracts";
import type { FirmListRow } from "@/lib/queries/firms";

// The list as it is first drawn. Nothing is pressed, so the router and the actions only need to exist.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: unknown;
    className?: string;
  }) => createElement("a", { href, className }, children as never),
  useLinkStatus: () => ({ pending: false }),
}));
vi.mock("@/lib/actions/search", () => ({
  startSearchAction: async () => ({}),
  pickFirstGroupAction: async () => ({}),
}));
vi.mock("@/lib/actions/learning", () => ({
  resetSimulationAction: async () => ({}),
  simulateGroupStepAction: async () => ({}),
}));

const { ClampQuote } = await import("@/components/ClampQuote");
const { FirmTable } = await import("@/components/FirmTable");
const { MissingSources, SearchProgress } = await import("@/components/Search");

const row = (position: number, more: Partial<FirmListRow> = {}): FirmListRow => ({
  firmId: `firm-${position}`,
  position,
  name: `TEST FIRM ${position} LTD`,
  reason: "made-up",
  sizeLabel: "solo",
  clientsInSectors: 10 * position,
  callLabel: "not_checked",
  statusKey: "new",
  statusText: "New",
  statusChangedAt: null,
  statusSimulated: false,
  statusShort: "New",
  notesMissing: false,
  possibleDuplicate: false,
  tags: [],
  ...more,
});
const cities = [{ cityKey: "testcity", cityLabel: "Testcity" }];
const table = (rows: FirmListRow[], more: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(FirmTable, {
      rows,
      cities,
      cityKey: "testcity",
      cityLabel: "Testcity",
      ...more,
    } as never),
  );
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");
const bodyRows = (html: string) =>
  html.split("<tbody>")[1].split("</tbody>")[0].split("<tr").slice(1).map(words);

describe("the Firms list on screen", () => {
  it("shows the firms in our order, names in normal case, each linked to its page", () => {
    const html = table([row(2), row(1), row(3)]);
    expect(bodyRows(html).map((text) => text.match(/Test Firm \d Ltd/)?.[0])).toEqual([
      "Test Firm 1 Ltd",
      "Test Firm 2 Ltd",
      "Test Firm 3 Ltd",
    ]);
    expect(html).toContain('href="/firms/firm-2"');
    expect(words(html)).toContain("Showing 3 of 3");
  });

  it("puts a firm with notes missing first", () => {
    const html = table([
      row(1),
      row(2),
      row(3, {
        notesMissing: true,
        statusKey: "notes_missing",
        statusShort: "Notes missing",
        statusText: "Notes missing: TEST Person",
      }),
    ]);
    expect(bodyRows(html)[0]).toContain("Test Firm 3 Ltd");
  });

  it("labels the client number as an estimate, and says no estimate when there is none", () => {
    const [first, second] = bodyRows(
      table([row(1, { clientsInSectors: 42 }), row(2, { clientsInSectors: null })]),
    );
    expect(first).toContain("42 est.");
    expect(second).toContain("no estimate");
  });

  it("shows type, call label, a possible duplicate and the website hints of a firm", () => {
    const [text] = bodyRows(
      table([
        row(1, {
          sizeLabel: "small_team",
          callLabel: "do_not_call",
          possibleDuplicate: true,
          tags: ["Names your sectors"],
        }),
      ]),
    );
    expect(text).toContain("Small team");
    expect(text).toContain("Do not call");
    expect(text).toContain("Possible duplicate");
    expect(text).toContain("Names your sectors");
  });

  it("reads the full status to a screen reader when the short one leaves something out", () => {
    const [text] = bodyRows(
      table([
        row(1, {
          statusKey: "call_back",
          statusShort: "Call back",
          statusText: "Call back 12 Jan 2030, TEST Person",
          statusChangedAt: "2030-01-05T10:00:00Z",
        }),
      ]),
    );
    expect(text).toContain("Call back : Call back 12 Jan 2030, TEST Person");
    expect(text).toContain("5 Jan 2030");
    expect(bodyRows(table([row(1)]))[0]).not.toContain("New : New");
  });

  it("says so when the list is empty", () => {
    expect(words(table([]))).toContain("No firm matches these filters.");
  });

  it("shows the simulation controls only when the page hands them over, which it does for a sales lead", () => {
    const progress = {
      total: 3,
      simulated: 2,
      withTranscript: 2,
      withResult: 1,
      analysed: 1,
      openProposals: 0,
    };
    expect(
      words(table([row(1)], { simulation: { groupId: "group-1", progress, busy: false } })),
    ).toContain("1 of 3 simulated calls done");
    expect(words(table([row(1)]))).not.toContain("Simulation");
  });
});

describe("the lines about a search", () => {
  const run = (more: Partial<SearchRunView> = {}): SearchRunView => ({
    id: "run-1",
    cityKey: "testcity",
    cityLabel: "Testcity",
    status: "running",
    step: "made_up",
    progressText: "Reading the register: 3 of 9 firms. ",
    firmsInPool: 12,
    missingSources: [],
    error: null,
    ...more,
  });
  const progress = (view: SearchRunView) =>
    words(renderToStaticMarkup(createElement(SearchProgress, { initial: view })));

  it("says a running search works in the background, with its progress and one full stop", () => {
    const text = progress(run());
    expect(text).toContain("Updating firms for Testcity in the background. You can keep working.");
    expect(text).toContain("Reading the register: 3 of 9 firms. 12 firms found so far.");
  });

  it("names a source the search ran without", () => {
    expect(progress(run({ missingSources: ["google_places"] }))).toContain(
      "Google listings were not searched: key missing.",
    );
    const missing = words(
      renderToStaticMarkup(createElement(MissingSources, { sources: ["companies_house"] })),
    );
    expect(missing).toContain("This search ran without one of its sources.");
    expect(missing).toContain("Companies House was not searched: key missing.");
    expect(renderToStaticMarkup(createElement(MissingSources, { sources: [] }))).toBe("");
  });
});

describe("the exact words a fact came from", () => {
  const quote = (text: string) =>
    renderToStaticMarkup(createElement(ClampQuote, { text, about: "Retail" }));

  it("shows a short quote whole, with what it is about", () => {
    const html = quote("We look after made-up shops.");
    expect(words(html)).toContain("Exact words for Retail: Retail: “We look after made-up shops.”");
    expect(html).not.toContain("<button");
  });

  it("cuts a quote longer than 150 characters to three lines until it is opened", () => {
    const html = quote("word ".repeat(31));
    expect(html).toContain("line-clamp-3");
    expect(html).toContain("Show all");
    expect(quote("x".repeat(150))).not.toContain("Show all");
  });
});
