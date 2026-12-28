import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ScriptPanel } from "@/components/Script";
import type { Step } from "@/components/script-text";
import { FACT, type FactRow } from "@/lib/facts";
import { openingLine } from "@/lib/playbook/sheet";

// Made-up steps, a made-up line and a made-up firm.
const step = (id: string, number: number | null, more: Partial<Step> = {}): Step => ({
  id,
  title: `Title of ${id}`,
  number,
  branch: false,
  when: null,
  say: [`Say for ${id}.`],
  instruction: null,
  ...more,
});
const steps = [
  step("someone_else", null, { branch: true, when: "If someone else answers" }),
  step("who_and_why", 1),
  step("offer", 2),
];
const opening = {
  line: "I saw on your website that you prepare cash flow forecasts. When a forecast shows a gap, what do you usually suggest first?",
  quote: "We prepare cash flow forecasts & management accounts",
  sourceUrl: "https://made-up-firm.example/services",
  firmId: "00000000-0000-4000-8000-000000000001",
  scriptVersion: 3,
};
const panel = (props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(ScriptPanel, {
      steps,
      doubts: [],
      version: 3,
      fill: { theirName: "Sam", myName: "Alex", reason: null },
      ...props,
    } as never),
  );
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

describe("the opening line on the firm page and the call page", () => {
  it("is absent when the firm has no line: the script is shown exactly as without the feature", () => {
    const without = panel();
    expect(without).not.toContain("Opening line");
    expect(without).not.toContain("From their site");
    expect(without).not.toContain("data-opening-line");
    expect(panel({ opening: null })).toBe(without);
    expect(panel({ opening: null, openingAtFirstStep: true })).toBe(without);
  });

  it("shows the line, a copy button, the exact quote and a link to the page it is on", () => {
    const html = panel({ opening });
    const text = words(html);
    expect(text).toContain("Opening line");
    expect(text).toContain(opening.line);
    expect(text).toContain("Copy opening line");
    expect(text).toContain(`From their site: \u201c${opening.quote}\u201d`);
    expect(html).toContain('href="https://made-up-firm.example/services"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(text).toContain("made-up-firm.example");
  });

  it("sits above the script on the firm page, and inside the first step of the call on the call page", () => {
    const top = panel({ opening });
    expect(top.indexOf("data-opening-line")).toBeLessThan(top.indexOf("Call script, version 3"));
    const inStep = panel({ opening, openingAtFirstStep: true });
    const first = inStep.indexOf('data-step="who_and_why"');
    const at = inStep.indexOf("data-opening-line");
    expect(at).toBeGreaterThan(first);
    expect(at).toBeLessThan(inStep.indexOf("Say for who_and_why."));
    expect(at).toBeLessThan(inStep.indexOf('data-step="offer"'));
    expect(inStep.match(/data-opening-line/g)).toHaveLength(1);
  });

  it("adds nothing that can phone or email, and no link for an address that is not a web page", () => {
    const html = panel({ opening: { ...opening, sourceUrl: "javascript:alert(1)" } });
    expect(html).not.toMatch(/tel:|mailto:|javascript:/);
    expect(words(html)).toContain("From their site");
  });

  it("is left out of the small reference copy of the script", () => {
    expect(panel({ opening, compact: true })).not.toContain("data-opening-line");
  });
});

describe("the opening line read from the saved fact", () => {
  const fact = (more: Partial<FactRow> = {}): FactRow => ({
    id: "f1",
    firm_id: opening.firmId,
    key: FACT.webOpeningLine,
    status: "found",
    value: opening.line,
    is_estimate: false,
    source: "website",
    source_url: opening.sourceUrl,
    quote: opening.quote,
    page_snapshot_id: "00000000-0000-4000-8000-0000000000a1",
    fetched_at: "2026-01-01T00:00:00Z",
    superseded_at: null,
    removed_at: null,
    removed_reason: null,
    ...more,
  });
  const read = (row?: FactRow) =>
    openingLine(new Map(row ? [[FACT.webOpeningLine as string, row]] : []));

  it("is the line with its quote and page", () => {
    expect(read(fact())).toEqual({
      line: opening.line,
      quote: opening.quote,
      sourceUrl: opening.sourceUrl,
    });
  });

  it("is nothing without a fact, for 'nothing suitable', without a quote, or once removed", () => {
    expect(read()).toBeNull();
    expect(read(fact({ status: "not_found", value: null, quote: null }))).toBeNull();
    expect(read(fact({ quote: null }))).toBeNull();
    expect(read(fact({ value: "  " }))).toBeNull();
    expect(read(fact({ removed_at: "2026-01-02T00:00:00Z" }))).toBeNull();
  });
});
