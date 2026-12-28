import { describe, expect, it } from "vitest";
import {
  ALREADY_RAISES_FINANCE,
  buildQuestion,
  CLOSINGS,
  situationFor,
  SITUATIONS,
  situationsInQuote,
} from "./situations";

const must = (key: string) => {
  const found = situationFor(key);
  if (!found) throw new Error(`no situation ${key}`);
  return found;
};
/** Every question the table can produce, with the made-up firm ids that produce them. */
const everyQuestion = () => {
  const all = new Set<string>();
  for (const situation of SITUATIONS)
    for (let n = 0; n < 60; n++) {
      all.add(buildQuestion(situation, `made-up-firm-${n}`));
      all.add(buildQuestion(situation, `made-up-firm-${n}`, true));
    }
  return [...all];
};

describe("the table of funding situations", () => {
  it("has 15 to 25 entries with different keys, each with two ways to say what happens", () => {
    expect(SITUATIONS.length).toBeGreaterThanOrEqual(15);
    expect(SITUATIONS.length).toBeLessThanOrEqual(25);
    expect(new Set(SITUATIONS.map((s) => s.key)).size).toBe(SITUATIONS.length);
    for (const s of SITUATIONS) {
      expect(s.key).toMatch(/^[a-z_]+$/);
      expect(s.happens.length).toBeGreaterThanOrEqual(2);
      expect(new Set(s.happens).size).toBe(s.happens.length);
      expect(s.about.trim()).not.toBe("");
    }
  });

  it.each([
    ["construction", "We look after builders and subcontractors under CIS"],
    ["hospitality", "Accounts for restaurants, cafés and takeaways"],
    ["licensed_trade", "Accountancy services to the licensed trade"],
    ["property", "Most of our clients are landlords"],
    ["start_ups", "We help start-ups get going"],
    ["healthcare", "Specialist accountants for dentists and pharmacies"],
    ["creators", "We work with creators and influencers"],
    ["self_employed", "Support for sole traders and freelancers"],
    ["manufacturing", "Advice for manufacturers"],
    ["transport", "We act for hauliers and couriers"],
    ["retail", "Accounts for shops and online sellers"],
    ["cash_flow", "We prepare cash flow forecasts"],
    ["growth", "We help ambitious businesses grow"],
    ["owner_managed", "We specialise in owner managed businesses"],
    ["small_business", "Tax support for small businesses"],
    ["raises_finance", "We make introductions to lenders"],
  ])("allows %s for a quote that names it", (key, quote) => {
    expect(situationsInQuote(quote).map((s) => s.key)).toContain(key);
  });

  it("allows a situation only when the quote has one of its words", () => {
    const quote = "We prepare year end accounts and tax returns for our clients";
    expect(situationsInQuote(quote)).toEqual([]);
    expect(situationsInQuote("Specialist accountants for dentists").map((s) => s.key)).toEqual([
      "healthcare",
    ]);
    // A word inside another word does not count.
    expect(situationsInQuote("We are a shopfront practice in a barn").map((s) => s.key)).toEqual(
      [],
    );
  });

  it("knows no situation under an unknown key", () => {
    expect(situationFor("made_up")).toBeNull();
    expect(situationFor(7)).toBeNull();
  });
});

describe("the question written from a situation", () => {
  it("is the same for the same firm, every time", () => {
    const s = must("construction");
    expect(buildQuestion(s, "made-up-firm-1")).toBe(buildQuestion(s, "made-up-firm-1"));
  });

  it("names the clients, what happens to them and one of the fixed closings", () => {
    const s = must("construction");
    const question = buildQuestion(s, "made-up-firm-1");
    expect(question.startsWith("When one of your construction clients ")).toBe(true);
    expect(s.happens.some((h) => question.includes(h))).toBe(true);
    expect(CLOSINGS.some((c) => question.endsWith(`, ${c}`))).toBe(true);
  });

  it("spreads firms over every wording and every closing", () => {
    const s = must("hospitality");
    const seen = new Set(
      Array.from({ length: 60 }, (_, n) => buildQuestion(s, `made-up-firm-${n}`)),
    );
    expect(seen.size).toBe(s.happens.length * CLOSINGS.length);
  });

  it("never gives two different situations the same question", () => {
    for (const a of SITUATIONS)
      for (const b of SITUATIONS) {
        if (a === b || a.who === b.who) continue;
        for (let n = 0; n < 20; n++)
          expect(buildQuestion(a, `made-up-firm-${n}`)).not.toBe(
            buildQuestion(b, `made-up-firm-${n}`),
          );
      }
  });

  it("asks a firm that already raises finance about what falls outside that", () => {
    const question = buildQuestion(must("property"), "made-up-firm-1", true);
    expect(question.startsWith("When one of your property clients ")).toBe(true);
    expect(ALREADY_RAISES_FINANCE.some((h) => question.includes(h))).toBe(true);
    // A forecast cannot need funding: the clients are named instead.
    expect(buildQuestion(must("cash_flow"), "made-up-firm-1", true)).toMatch(
      /^When one of your clients needs /,
    );
  });

  it("is always an open question in plain words: no dash, no number, nothing said for Capzy", () => {
    for (const question of everyQuestion()) {
      expect(question).toMatch(/^When [a-z' -]+, (what|who|where) [a-z ]+\?$/);
      expect(question).not.toMatch(/[\u2012-\u2015\d£%"]/);
      expect(question).not.toMatch(/\b(capzy|we|our|us|guarantee|promise|free)\b/i);
      expect(question.length).toBeLessThan(130);
    }
  });

  it("uses British spelling", () => {
    expect(everyQuestion().join(" ")).not.toMatch(/\b(\w+ize[ds]?|color|center|program)\b/i);
  });
});
