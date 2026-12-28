import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RecordingAnswer, RecordingContext } from "@/components/RecordingAnswer";
import { ScriptPanel } from "@/components/Script";
import type { Step } from "@/components/script-text";

const step = (id: string, number: number | null, more: Partial<Step> = {}): Step => ({
  id,
  title: `Title of ${id}`,
  number,
  branch: false,
  when: null,
  say: [`Say for ${id}, [name].`],
  instruction: null,
  ...more,
});
const steps = [
  step("who_and_why", 1),
  step("someone_else", null, { branch: true, when: "If someone else answers" }),
  step("offer", 2, { instruction: "Wait for [name] to answer." }),
];
const doubts = [
  { id: "cost", doubt: "Is there a cost?", answer: "A made-up answer about cost." },
  {
    id: "commission_allowed",
    doubt: "Am I allowed to take commission?",
    answer: "The general made-up answer.",
    sourceUrl: "https://rules.example/general",
  },
  {
    id: "fca",
    doubt: "Do I need permission?",
    answer: "Only Capzy knows.",
    needsCapzy: true,
    sourceUrl: "javascript:alert(1)",
  },
];
const fill = { theirName: "Sam", myName: "Alex", reason: null };
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");
const panel = (props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(ScriptPanel, { steps, doubts, version: 3, fill, ...props } as never),
  );

describe("the call script on screen", () => {
  it("shows the version, numbers the steps and names a branch by its condition", () => {
    const text = words(panel());
    expect(text).toContain("Call script, version 3");
    expect(text).toContain("1. Title of who_and_why");
    expect(text).toContain("If someone else answers");
    expect(text).not.toContain("Title of someone_else");
    expect(text).toContain("2. Title of offer");
  });

  it("fills the name we know into what is said and into the instruction", () => {
    const text = words(panel());
    expect(text).toContain("Say: Say for offer, Sam.");
    expect(text).toContain("Do Wait for Sam to answer.");
  });

  it("highlights a gap it could not fill, so it is not read out as it stands", () => {
    const html = panel({ fill: { theirName: null, myName: null, reason: null } });
    expect(html).toMatch(/<mark[^>]*>their name<\/mark>/);
    expect(html).not.toContain("[name]");
  });

  it("goes by step titles, without numbers, on the Script page", () => {
    const text = words(panel({ numbered: false, heading: false }));
    expect(text).toContain("Title of offer");
    expect(text).not.toContain("2. Title of offer");
    expect(text).not.toContain("Call script");
  });

  it("lists the likely doubts with their answers, and marks the one only Capzy can answer", () => {
    const text = words(panel());
    expect(text).toContain("Likely doubts");
    expect(text).toContain("Is there a cost? A made-up answer about cost.");
    expect(text).toContain("Capzy must answer this. Do not guess.");
  });

  it("links a doubt's source only when the address is a safe one", () => {
    const html = panel();
    expect(html).toContain('href="https://rules.example/general"');
    expect(html).not.toContain("javascript:");
  });

  it("puts the commission doubt first for a firm, opened, with its professional body's own rule", () => {
    const html = panel({
      commission: {
        bodyName: "TEST Body",
        note: "Made-up rule of that body.",
        sourceUrl: "https://rules.example/body",
      },
    });
    const text = words(html);
    expect(text.indexOf("Am I allowed to take commission?")).toBeLessThan(
      text.indexOf("Is there a cost?"),
    );
    expect(text).toContain("Professional body: TEST Body. Made-up rule of that body.");
    expect(text).not.toContain("The general made-up answer.");
    expect(html).toContain('href="https://rules.example/body"');
    expect(html).toMatch(/<details[^>]*open=""/);
    expect(text).toContain("(commission rules: see doubts)");
  });

  it("keeps the commission doubt closed when the body is not known, so nothing is claimed about it", () => {
    const html = panel({
      commission: { bodyName: null, note: "Ask which body they belong to.", sourceUrl: null },
    });
    expect(html).not.toMatch(/<details[^>]*open=""/);
    expect(words(html)).toContain("Ask which body they belong to.");
    expect(words(html)).not.toContain("Professional body:");
  });

  it("shows steps only, no doubts, in the small reference copy", () => {
    const text = words(panel({ compact: true }));
    expect(text).toContain("Say for offer, Sam.");
    expect(text).not.toContain("Likely doubts");
  });

  it("puts what belongs under a step directly under it, and extra items after the last step", () => {
    const html = panel({
      under: { offer: createElement("p", null, "UNDER-OFFER") },
      extra: createElement("li", null, "EXTRA-STEP"),
    });
    expect(html.indexOf("Say for offer")).toBeLessThan(html.indexOf("UNDER-OFFER"));
    expect(html.indexOf("UNDER-OFFER")).toBeLessThan(html.indexOf("Wait for"));
    expect(html.indexOf("Wait for")).toBeLessThan(html.indexOf("EXTRA-STEP"));
  });
});

describe("the recording answer under its script step", () => {
  const answerBox = (
    value: Partial<NonNullable<Parameters<typeof RecordingContext>[0]["value"]>> | null,
  ) =>
    renderToStaticMarkup(
      createElement(
        RecordingContext,
        {
          value:
            value === null
              ? null
              : {
                  answer: null,
                  canAnswer: true,
                  saving: false,
                  problem: null,
                  give: () => undefined,
                  ...value,
                },
        },
        createElement(RecordingAnswer),
      ),
    );

  it("offers both answers while none is given, and marks the step as the current one", () => {
    const html = answerBox({});
    expect(html).toContain("They agreed");
    expect(html).toContain("They refused");
    expect(html).toContain("data-current");
  });

  it("shows the settled answer and no buttons once it is given", () => {
    expect(answerBox({ answer: "agreed" })).toContain("Recording agreed");
    const refused = answerBox({ answer: "refused" });
    expect(refused).toContain("Recording refused");
    expect(refused).not.toContain("<button");
    expect(refused).not.toContain("data-current");
  });

  it("offers no buttons to someone who cannot answer: the call is saved or is not theirs", () => {
    const html = answerBox({ canAnswer: false });
    expect(html).toContain("No recording answer was given.");
    expect(html).not.toContain("<button");
  });

  it("switches the buttons off while the answer is being saved, and shows why saving failed", () => {
    expect(answerBox({ saving: true }).match(/disabled=""/g)).toHaveLength(2);
    expect(answerBox({ problem: "Made-up problem" })).toContain("Made-up problem");
  });

  it("shows nothing outside a call, where the script is only read", () => {
    expect(answerBox(null)).toBe("");
  });
});
