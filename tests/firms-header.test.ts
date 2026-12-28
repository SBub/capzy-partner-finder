import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { FirmsHeader as FirmsHeaderData, StartWithFirm } from "@/lib/queries/firms-header";

// The summary as it is first drawn. Nothing is pressed, so the link only needs to exist.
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

const { FirmsHeader } = await import("@/components/FirmsHeader");
const { FirmsHeaderSkeleton } = await import("@/components/Skeleton");

// Made-up firms, lines and quotes in a made-up city.
const firm = (position: number, more: Partial<StartWithFirm> = {}): StartWithFirm => ({
  firmId: `firm-${position}`,
  position,
  name: `TEST FIRM ${position} LTD`,
  line: `I saw on your website that you do made-up thing ${position}. What do you suggest first?`,
  quote: `We do made-up thing ${position}`,
  ...more,
});
const data = (more: Partial<FirmsHeaderData> = {}): FirmsHeaderData => ({
  onList: 20,
  found: 321,
  websitesRead: 87,
  withNumber: 65,
  startWith: [],
  ...more,
});
const render = (more: Partial<FirmsHeaderData> = {}, cityLabel = "Testcity") =>
  renderToStaticMarkup(createElement(FirmsHeader, { cityLabel, header: data(more) }));
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");
const items = (html: string) => html.split("<li").slice(1).map(words);

describe("the headline above the Firms list", () => {
  it("says how many firms are on the list, with the real number", () => {
    expect(words(render())).toContain("20 firms to call first in Testcity");
    expect(words(render({ onList: 19 }))).toContain("19 firms to call first in Testcity");
    expect(words(render({ onList: 19 }))).not.toContain("20 firms");
    expect(words(render({ onList: 1 }))).toContain("1 firm to call first in Testcity");
  });

  it("shows the four numbers it was given, each with its label", () => {
    const text = words(render({ onList: 19 }));
    expect(text).toContain("Firms found 321");
    expect(text).toContain("Websites read 87");
    expect(text).toContain("Phone number found 65");
    expect(text).toContain("On the list 19");
    expect(text).toContain("Prep tab");
  });
});

describe("the strip of firms to start with", () => {
  it("is not there at all when no firm on the list has an opening line", () => {
    const html = render();
    expect(html).not.toContain("data-start-with");
    expect(html).not.toContain("<li");
    expect(words(html)).not.toContain("Start with");
    expect(words(html)).not.toContain("From their site");
  });

  it("shows each firm with its place, its name linked to its page, the line and the exact quote", () => {
    const html = render({ startWith: [1, 2, 4, 5, 7].map((position) => firm(position)) });
    const rows = items(html);
    expect(words(html)).toContain("Start with these 5");
    expect(rows).toHaveLength(5);
    // A firm with no line is not in what the page was given: the places show the gap.
    expect(rows.map((row) => row.match(/Place (\d+)/)?.[1])).toEqual(["1", "2", "4", "5", "7"]);
    expect(rows[2]).toContain("Test Firm 4 Ltd");
    expect(rows[2]).toContain("I saw on your website that you do made-up thing 4.");
    expect(rows[2]).toContain("From their site: \u201cWe do made-up thing 4\u201d");
    expect(html).toContain('href="/firms/firm-4"');
  });

  it("says the real number when fewer than five firms have a line", () => {
    const three = render({ startWith: [firm(2), firm(3), firm(9)] });
    expect(words(three)).toContain("Start with these 3");
    expect(items(three)).toHaveLength(3);
    const single = render({ startWith: [firm(6)] });
    expect(words(single)).toContain("Start with this one");
    expect(items(single)).toHaveLength(1);
  });

  it("cuts a long quote to two lines and keeps all of it for the pointer", () => {
    const quote = "A made-up sentence from a made-up page. ".repeat(12).trim();
    const html = render({ startWith: [firm(1, { quote })] });
    expect(html).toContain("line-clamp-2");
    expect(html).toContain(`title="${quote}"`);
  });

  it("adds nothing that can phone or email, and only links into the app", () => {
    const html = render({ startWith: [1, 2, 3, 4, 5].map((position) => firm(position)) });
    expect(html).not.toMatch(/tel:|mailto:|javascript:/);
    const links = [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
    expect(links).toHaveLength(5);
    expect(links.every((href) => href.startsWith("/firms/"))).toBe(true);
  });
});

describe("the summary while it loads", () => {
  it("is announced once and holds no number", () => {
    const html = renderToStaticMarkup(createElement(FirmsHeaderSkeleton));
    expect(words(html)).toContain("Loading the summary of the list");
    expect(words(html)).not.toMatch(/\d/);
  });
});
