import { z } from "zod";
import { EXTRACT_SETTINGS } from "../extract/settings";
import { normaliseWhitespace } from "../extract/text";
import { addressesTheReader, type SavedPage } from "../extract/verify";
import { buildQuestion, situationFor, situationsInQuote } from "./situations";

/**
 * The checks an opening line passes before it is saved. The model picks a quote, writes ONE
 * sentence about it and names one funding situation from our own table (./situations). Nothing it
 * writes is trusted. The rule behind every check: the salesperson may say about the firm only what
 * the quote under the line says.
 *
 * The line has two sentences. The first is the model's: every word of it must be a word of the
 * quote or a plain framing word ("I saw on your website that you ..."). The second, the question,
 * is written by code from the situation, and a situation may be used only when the quote itself
 * contains one of its trigger words. These are word checks, not understanding: they stop an
 * invented number, name or service, and a person still reads the line next to its quote.
 */
const LIMITS = EXTRACT_SETTINGS.openingLine;

export type OpeningLine = { quote: string; line: string; page: SavedPage; situation: string };
export type LineCheck = ({ ok: true } & OpeningLine) | { ok: false; reason: string };

/** What the checks need to know about the firm, apart from its pages. */
export type LineContext = {
  /** The firm's id: it decides which wording of the question this firm gets. */
  seed: string;
  /** The website says the firm already helps clients raise finance. */
  helpsRaiseFinance: boolean;
};

const Answer = z.object({
  quote: z.string(),
  statement: z.string(),
  situation: z.string(),
  page: z.number().int().optional(),
});

/** True when the model answered that the pages hold nothing to build a line from. */
export function saysNone(answer: Record<string, unknown>): boolean {
  return answer.none === true;
}

/** Words that frame what the website says. They carry no fact about the firm. */
const FRAME = `i i'm i've saw see seen noticed notice read reading website site page pages says say
said mention mentions mentioned that you your you're you've yours the a an and or of for to in on
with at as by from is are do does also both like such their them they who which it its it's this
those these clients client businesses business firm practice team work works working help helps
helping support supports supporting offer offers offering provide provides providing look looks
looking after serve serves focus focuses specialise specialises specialising including include
includes service services among part own talks talk about describes describe lists list there have
has been was were be not just already too so out up into across through while when where how what
can could would many some all any each every most more lot range kind kinds type types sort area
areas thing things particular particularly especially mainly came come highlight highlights name
names named one line under along`;

const words = (text: string) => new Set(text.split(/\s+/).filter(Boolean));
const FRAME_WORDS = words(FRAME);
/** The framing words as text, for the prompt: the model is told exactly what the check allows. */
export const ALLOWED_WORDS = [...FRAME_WORDS].join(" ");

/** Numbers written as words. "One" is left out: it is also a pronoun. */
const NUMBER_WORDS =
  /\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|hundreds|thousand|thousands|million|millions|billion|dozen|dozens)\b/gi;

/** The speaker is one salesperson. "We", "our" and the company name would be a claim about Capzy. */
const SPEAKS_FOR_CAPZY =
  /\b(capzy|we|we'(ll|re|ve|d)|our|ours|us|guarantee\w*|promise\w*|commission|free)\b/i;

// Hyphen-like marks that are not the plain hyphen: figure dash, en dash, em dash, bar, minus.
const DASH = /[\u2012-\u2015\u2212]/;
const DOUBLE_QUOTE = /["\u201c\u201d\u00ab\u00bb]/;

const plain = (text: string) => text.replace(/[\u2018\u2019]/g, "'");
const tokens = (text: string) => plain(text).match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) ?? [];

/** A word without its common endings, so "forecasts" and "forecasting" are the same word. */
function stem(word: string): string {
  const w = word.toLowerCase().replace(/'.*$/, "");
  for (const ending of ["ings", "ing", "ers", "ies", "ed", "es", "er", "s"]) {
    if (w.endsWith(ending) && w.length - ending.length >= 4) return w.slice(0, -ending.length);
  }
  return w;
}

/** Is this word one the quote uses? The same word, or the same word with another ending. */
function inQuote(word: string, quoteWords: Set<string>, quoteStems: string[]): boolean {
  const lower = word.toLowerCase().replace(/'s$/, "");
  if (quoteWords.has(lower)) return true;
  const s = stem(lower);
  return quoteStems.some(
    (q) => q === s || (Math.min(q.length, s.length) >= 4 && (q.startsWith(s) || s.startsWith(q))),
  );
}

/** The quote as an exact piece of one saved page: the page the model named, or else any page. */
function findQuote(quote: string, pageNumber: number | undefined, pages: SavedPage[]) {
  const q = normaliseWhitespace(quote);
  const named = pages.find((p) => p.number === pageNumber);
  const ordered = named ? [named, ...pages.filter((p) => p !== named)] : pages;
  const page = ordered.find((p) => normaliseWhitespace(p.text).includes(q));
  return page ? { quote: q, page } : null;
}

const refuse = (reason: string): LineCheck => ({ ok: false, reason });

/**
 * Checks one answer of the model against the saved pages and writes the line. Pure. The reason of
 * a refusal is given back to the model once, so it names the word or the rule.
 */
export function verifyOpeningLine(
  answer: Record<string, unknown>,
  pages: SavedPage[],
  context: LineContext,
): LineCheck {
  const parsed = Answer.safeParse(answer);
  if (!parsed.success)
    return refuse("the answer needs a quote, a statement and a situation, all as text");

  const quoteText = normaliseWhitespace(parsed.data.quote);
  if (quoteText.length < LIMITS.minQuoteChars || quoteText.length > LIMITS.maxQuoteChars)
    return refuse(
      `the quote must have ${LIMITS.minQuoteChars} to ${LIMITS.maxQuoteChars} characters`,
    );
  const found = findQuote(quoteText, parsed.data.page, pages);
  if (!found) return refuse("the quote is not an exact piece of a saved page of this firm");
  if (addressesTheReader(found.quote))
    return refuse("the quote speaks to the reader instead of describing the firm");

  // The situation must be one of ours, and the quote itself must contain one of its trigger words.
  const situation = situationFor(parsed.data.situation);
  const supported = situationsInQuote(found.quote);
  if (!situation || !supported.includes(situation))
    return refuse(
      supported.length > 0
        ? `the situation "${parsed.data.situation}" is not supported by the quote; this quote supports only: ${supported.map((s) => s.key).join(", ")}`
        : `no situation is supported by this quote: choose a quote that names a kind of client or a kind of work from the list`,
    );

  const statement = plain(normaliseWhitespace(parsed.data.statement));
  if (DASH.test(statement)) return refuse("the statement must not contain a dash");
  if (DOUBLE_QUOTE.test(statement))
    return refuse("the statement must not contain quotation marks: the quote is shown under it");
  if (!/^[^.!?]+\.$/.test(statement))
    return refuse("the statement must be exactly one sentence that ends with a full stop");

  const speaksFor = statement.match(SPEAKS_FOR_CAPZY);
  if (speaksFor)
    return refuse(
      `the statement must not speak for Capzy or promise anything (found "${speaksFor[0]}")`,
    );

  const quoteWords = new Set(tokens(found.quote).map((w) => w.toLowerCase().replace(/'s$/, "")));
  const quoteStems = [...quoteWords].map(stem);

  // Numbers, as figures or as words, and money or percent signs: only what the quote prints.
  const quoteFigures: string[] = found.quote.match(/\d+/g) ?? [];
  for (const figure of statement.match(/\d+/g) ?? [])
    if (!quoteFigures.includes(figure)) return refuse(`the number ${figure} is not in the quote`);
  for (const word of statement.match(NUMBER_WORDS) ?? [])
    if (!quoteWords.has(word.toLowerCase()))
      return refuse(`the number "${word}" is not in the quote`);
  for (const sign of statement.match(/[£$€%]/g) ?? [])
    if (!found.quote.includes(sign)) return refuse(`"${sign}" is not in the quote`);

  // On a website "you" is the firm's client. Said aloud to the accountant it would be the accountant.
  const mixedUp = statement.match(
    /\blike you\b|\byour (?!website|site|page|pages|clients?|team|firm|practice|own)\w+/i,
  );
  if (mixedUp)
    return refuse(
      `in the statement "${mixedUp[0]}" would mean the accountant: say "your clients" or "their"`,
    );

  for (const [index, word] of tokens(statement).entries()) {
    const lower = word.toLowerCase();
    // A name: a capital letter inside the sentence. Only names the quote prints may be said.
    if (index > 0 && /^[A-Z]/.test(word) && !/^I('|$)/.test(word) && !quoteWords.has(lower))
      return refuse(`the name "${word}" is not in the quote`);
    if (lower.length < 3 && !/^[A-Z]{2}$/.test(word)) continue;
    if (FRAME_WORDS.has(lower) || FRAME_WORDS.has(lower.replace(/'.*$/, ""))) continue;
    if (inQuote(word, quoteWords, quoteStems)) continue;
    return refuse(
      `the statement says "${word}", which the quote does not say: use the words of the quote`,
    );
  }

  const line = `${statement} ${buildQuestion(situation, context.seed, context.helpsRaiseFinance)}`;
  if (line.length < LIMITS.minLineChars || line.length > LIMITS.maxLineChars)
    return refuse(
      `the line must have ${LIMITS.minLineChars} to ${LIMITS.maxLineChars} characters with its question; the statement is too ${line.length < LIMITS.minLineChars ? "short" : "long"}`,
    );
  // The question is ours, but the finished line is held to the same rules as a whole.
  if (!line.endsWith("?") || DASH.test(line) || SPEAKS_FOR_CAPZY.test(line))
    return refuse("the finished line broke a rule of its own");
  return { ok: true, quote: found.quote, line, page: found.page, situation: situation.key };
}
