import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ScriptPanel } from "@/components/Script";
import { scriptAsText, withOpeningLine, type Step } from "@/components/script-text";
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
const GREETING = "Hi [name], it's [me] from Capzy. We help small businesses find finance.";
const steps = [
  step("someone_else", null, { branch: true, when: "If someone else answers" }),
  step("who_and_why", 1, {
    say: [`${GREETING} I'm calling because [true reason from the firm's sheet].`],
  }),
  step("offer", 2),
];
const opening = {
  line: "I saw on your website that you prepare cash flow forecasts. When a forecast for one of your clients shows a gap, what do you usually suggest?",
  quote: "We prepare cash flow forecasts & management accounts",
  sourceUrl: "https://made-up-firm.example/services",
  firmId: "00000000-0000-4000-8000-000000000001",
  scriptVersion: 3,
};
const fill = {
  theirName: "Sam",
  myName: "Alex",
  reason: "your website says you work with retail businesses",
};
const panel = (props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(ScriptPanel, { steps, doubts: [], version: 3, fill, ...props } as never),
  );
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");
/** The markup of one step of the script. */
const stepHtml = (html: string, id: string) =>
  html.slice(html.indexOf(`data-step="${id}"`)).split("</li>")[0];

describe("the opening line inside the first step of the script", () => {
  it("is absent when the firm has no line: the script is exactly as without the feature", () => {
    const without = panel();
    expect(without).not.toContain("From their site");
    expect(without).not.toContain("data-opening-line");
    expect(words(without)).toContain(
      "Hi Sam, it's Alex from Capzy. We help small businesses find finance. I'm calling because your website says you work with retail businesses.",
    );
    expect(panel({ opening: null })).toBe(without);
  });

  it("is said in step 1 after the greeting, in one block, and replaces the old reason sentence", () => {
    const html = panel({ opening });
    const first = stepHtml(html, "who_and_why");
    const text = words(first);
    expect(text).toContain(
      `Hi Sam, it's Alex from Capzy. We help small businesses find finance. ${opening.line}`,
    );
    expect(words(html)).not.toContain("I'm calling because");
    expect(words(html)).not.toContain("your website says you work with retail businesses");
    // One block to say: a single "Say:" in the step, with the greeting and the line as its paragraphs.
    expect(first.match(/Say: /g)).toHaveLength(1);
    expect(first.match(/border-lime/g)).toHaveLength(1);
    // No separate card above the script.
    expect(html.indexOf("Call script, version 3")).toBeLessThan(html.indexOf(opening.line));
    expect(words(html)).not.toContain("Opening line ");
  });

  it("shows the exact quote, a link to its page and a copy button under the block, in that step only", () => {
    const html = panel({ opening });
    const first = stepHtml(html, "who_and_why");
    const text = words(first);
    expect(text).toContain(`From their site: \u201c${opening.quote}\u201d`);
    expect(first).toContain('href="https://made-up-firm.example/services"');
    expect(first).toContain('rel="noopener noreferrer"');
    expect(text).toContain("Copy opening");
    expect(first.indexOf(opening.line)).toBeLessThan(first.indexOf("From their site"));
    expect(html.match(/data-opening-line/g)).toHaveLength(1);
    expect(stepHtml(html, "offer")).not.toContain("From their site");
  });

  it("leaves every other step as it was", () => {
    expect(stepHtml(panel({ opening }), "offer")).toBe(stepHtml(panel(), "offer"));
    expect(stepHtml(panel({ opening }), "someone_else")).toBe(stepHtml(panel(), "someone_else"));
  });

  it("adds nothing that can phone or email, and no link for an address that is not a web page", () => {
    const html = panel({ opening: { ...opening, sourceUrl: "javascript:alert(1)" } });
    expect(html).not.toMatch(/tel:|mailto:|javascript:/);
    expect(words(html)).toContain("From their site");
  });
});

describe("the script text of a firm with an opening line", () => {
  it("drops only the sentence with the reason gap and says the line next", () => {
    const { steps: changed, stepId } = withOpeningLine(steps, opening.line);
    expect(stepId).toBe("who_and_why");
    expect(changed[1].say).toEqual([GREETING, opening.line]);
    expect(changed[0]).toBe(steps[0]);
    expect(changed[2]).toBe(steps[2]);
    // The saved script is not changed.
    expect(steps[1].say[0]).toContain("I'm calling because");
  });

  it("gives back the same steps without a line", () => {
    expect(withOpeningLine(steps, null)).toEqual({ steps, stepId: null });
    expect(withOpeningLine(steps, "  ").steps).toBe(steps);
  });

  it("puts the line in the first step when no step has a reason gap, and keeps that step's words", () => {
    const plain = [
      step("someone_else", null, { branch: true }),
      step("hello", 1),
      step("offer", 2),
    ];
    const { steps: changed, stepId } = withOpeningLine(plain, opening.line);
    expect(stepId).toBe("hello");
    expect(changed[1].say).toEqual(["Say for hello.", opening.line]);
  });

  it("copies the script with the line in place of the reason", () => {
    const text = scriptAsText(withOpeningLine(steps, opening.line).steps, fill);
    expect(text).toContain(
      `1. Title of who_and_why\nHi Sam, it's Alex from Capzy. We help small businesses find finance.\n${opening.line}`,
    );
    expect(text).not.toContain("I'm calling because");
    expect(scriptAsText(steps, fill)).toContain("I'm calling because your website says");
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
