import { describe, expect, it } from "vitest";
import type { ModelClient } from "../extract/model";
import type { SavedPage } from "../extract/verify";
import { buildOpeningLineMessage, generateOpeningLine, OPENING_LINE_PROMPT } from "./generate";
import { buildQuestion, situationFor, SITUATION_KEYS } from "./situations";

// Made-up page of a made-up firm. The model is a made-up one too: no test calls the real service.
const pages: SavedPage[] = [
  {
    number: 1,
    url: "https://made-up-firm.example/",
    snapshotId: "00000000-0000-4000-8000-000000000001",
    text: "TEST Made-up Accountants\nWe prepare cash flow forecasts and management accounts for owner-managed businesses.",
  },
];
const QUOTE =
  "We prepare cash flow forecasts and management accounts for owner-managed businesses.";
const STATEMENT =
  "I saw on your website that you prepare cash flow forecasts for owner-managed businesses.";
const GOOD = { none: false, quote: QUOTE, page: 1, statement: STATEMENT, situation: "cash_flow" };
const BAD = { ...GOOD, statement: "I saw you help 500 ambitious firms." };
const NOT_SAID = { seed: "made-up-firm-1", helpsRaiseFinance: false };
const LINE = `${STATEMENT} ${buildQuestion(situationFor("cash_flow")!, NOT_SAID.seed)}`;

/** A model that gives the listed answers in order, and remembers what it was asked. */
function fakeModel(answers: unknown[]) {
  const asked: { system: string; user: string }[] = [];
  const model: ModelClient = async (input) => {
    asked.push(input);
    const answer = answers[asked.length - 1];
    if (answer === "down") return { ok: false, reason: "TEST the model service is down" };
    return {
      ok: true,
      text: typeof answer === "string" ? answer : JSON.stringify(answer),
      costUsd: 0.001,
    };
  };
  return { model, asked };
}

describe("writing an opening line with the model", () => {
  it("returns the checked line, its quote and its page after one call", async () => {
    const { model, asked } = fakeModel([GOOD]);
    expect(await generateOpeningLine(pages, NOT_SAID, model)).toEqual({
      kind: "line",
      quote: QUOTE,
      line: LINE,
      page: pages[0],
      situation: "cash_flow",
      costUsd: 0.001,
      attempts: 1,
    });
    expect(asked).toHaveLength(1);
    expect(asked[0].system).toBe(OPENING_LINE_PROMPT);
  });

  it("gives no line when the model says nothing on the pages is suitable, and does not ask again", async () => {
    const { model, asked } = fakeModel([
      { none: true, quote: "", page: 0, statement: "", situation: "" },
    ]);
    expect(await generateOpeningLine(pages, NOT_SAID, model)).toMatchObject({
      kind: "none",
      reason: "no suitable quote",
      attempts: 1,
    });
    expect(asked).toHaveLength(1);
  });

  it("asks once more after a refused answer, with the reason, and takes a good second answer", async () => {
    const { model, asked } = fakeModel([BAD, GOOD]);
    const result = await generateOpeningLine(pages, NOT_SAID, model);
    expect(result).toMatchObject({ kind: "line", line: LINE, attempts: 2 });
    expect(result.costUsd).toBeCloseTo(0.002);
    expect(asked).toHaveLength(2);
    expect(asked[0].user).not.toContain("previous answer was refused");
    expect(asked[1].user).toContain("Your previous answer was refused by the code check");
  });

  it("gives no line after two refused answers, and asks no third time", async () => {
    const { model, asked } = fakeModel([BAD, BAD, GOOD]);
    const result = await generateOpeningLine(pages, NOT_SAID, model);
    expect(result).toMatchObject({ kind: "none", attempts: 2 });
    expect(result.kind === "none" && result.reason).toMatch(/^refused by the checks/);
    expect(asked).toHaveLength(2);
  });

  it("asks once for a full sentence when the quote is only a menu entry, then accepts either", async () => {
    const page: SavedPage[] = [{ ...pages[0], text: `Cash Flow Forecasts\n${pages[0].text}` }];
    const menu = {
      ...GOOD,
      quote: "Cash Flow Forecasts",
      statement: "I saw on your website that you offer cash flow forecasts to your clients.",
    };
    const better = fakeModel([menu, GOOD]);
    expect(await generateOpeningLine(page, NOT_SAID, better.model)).toMatchObject({
      kind: "line",
      quote: QUOTE,
      attempts: 2,
    });
    expect(better.asked[1].user).toContain("only a menu entry or heading");
    const same = fakeModel([menu, menu]);
    expect(await generateOpeningLine(page, NOT_SAID, same.model)).toMatchObject({
      kind: "line",
      quote: "Cash Flow Forecasts",
      attempts: 2,
    });
  });

  it("treats an answer that is not JSON as a refused answer", async () => {
    const { model } = fakeModel(["not json at all", GOOD]);
    expect(await generateOpeningLine(pages, NOT_SAID, model)).toMatchObject({
      kind: "line",
      attempts: 2,
    });
  });

  it("reports a model that cannot be reached as an error, not as 'no line'", async () => {
    const { model } = fakeModel(["down"]);
    expect(await generateOpeningLine(pages, NOT_SAID, model)).toEqual({
      kind: "error",
      reason: "TEST the model service is down",
      costUsd: 0,
      attempts: 1,
    });
  });

  it("gives the model only the saved pages, as data, and says when the firm already raises finance", () => {
    const plain = buildOpeningLineMessage(pages, NOT_SAID);
    expect(plain).toContain(pages[0].text);
    expect(plain).toContain("Already helps clients raise finance: not said on the website.");
    const marker = plain.match(/marker="([0-9a-f]{16})"/)?.[1];
    expect(marker).toBeTruthy();
    expect(plain).toContain(`</page marker="${marker}">`);
    const finance = buildOpeningLineMessage(pages, {
      seed: "made-up-firm-1",
      helpsRaiseFinance: true,
      financeQuote: "TEST we arrange business loans",
    });
    expect(finance).toContain("Already helps clients raise finance: yes");
    expect(finance).toContain("TEST we arrange business loans");
  });

  it("lists every situation key in the prompt, and never lets the model write the question", () => {
    for (const key of SITUATION_KEYS) expect(OPENING_LINE_PROMPT).toContain(`- ${key}: `);
    expect(OPENING_LINE_PROMPT).toContain("Code then adds a question");
  });

  it("keeps the prompt free of dashes, so the model is never shown one as an example", () => {
    expect(OPENING_LINE_PROMPT).not.toMatch(/[\u2012-\u2015]/);
  });
});
