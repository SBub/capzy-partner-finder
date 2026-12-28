import { z } from "zod";
import { EXTRACT_SETTINGS } from "../extract/settings";
import { normaliseWhitespace } from "../extract/text";
import { addressesTheReader, type SavedPage } from "../extract/verify";

/**
 * The checks an opening line passes before it is saved. The model writes the line; nothing it
 * writes is trusted. The rule behind every check: the salesperson may say only what the quote
 * under the line says, plus a question.
 *
 * The line has exactly two sentences. The first says what the website says, the second asks an
 * open question. Every word of the first sentence must be a word of the quote or a plain framing
 * word ("I saw that you ..."). The question may also use everyday words about finding funding.
 * These are word checks, not understanding: they stop an invented number, name or service, and a
 * person still reads the line next to its quote.
 */
const LIMITS = EXTRACT_SETTINGS.openingLine;

export type OpeningLine = { quote: string; line: string; page: SavedPage };
export type LineCheck = ({ ok: true } & OpeningLine) | { ok: false; reason: string };

const Answer = z.object({
  quote: z.string(),
  line: z.string(),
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

/** Everyday words for a question about how clients find funding. Allowed in the question only. */
const ASKING = `funding fund funds funded finance financing financed money cash capital borrow
borrowing lender lenders lending loan loans bank banks broker brokers need needs needed needing
usually typically normally tend tends generally often today currently now present moment days find
finding found get getting gets go goes going turn turns point send refer direct suggest recommend
advise first next then happen happens handle handled comes ask asks asking approach raise raising
source sourcing arrange arranging secure access option options route routes place places want wants
wanting try tries start starts begin short gap gaps shortfall extra outside beyond else other
another elsewhere yourself yourselves themselves someone somebody anyone anything something usual
step steps way ways process conversation conversations question grow grows growth growing expand
expanding invest investing tight tighter stretched pressure slow late pay paid payment payments
bridge cover covering quickly fast urgent big bigger larger small smaller new owner owners people
end did done doing make makes take takes tell think feel hear heard deal dealing case cases
situation situations arise arises show shows showing mean means lead leads main biggest common
commonly typical rather instead still ever always sometimes yet once before during between without
within than if but because since until though either whether whom whose why will might may must
should their here he she him her my me am being had having got give gives given giving at no only
same very well even again few much off over under down onto around nor leave leaves left run
runs running dry enough possible cannot says look looks kind right best good help helps helped
through plan plans planning ahead see sees thinking decide decides choose chooses use uses used
don't doesn't isn't aren't
can't that's what's who's there's they're haven't hasn't won't wouldn't couldn't`;

const words = (text: string) => new Set(text.split(/\s+/).filter(Boolean));
const FRAME_WORDS = words(FRAME);
const ASKING_WORDS = new Set([...FRAME_WORDS, ...words(ASKING)]);
/** The two word lists as text, for the prompt: the model is told exactly what the check allows. */
export const ALLOWED_WORDS = {
  statement: [...FRAME_WORDS].join(" "),
  question: [...words(ASKING)].join(" "),
};

/** Numbers written as words. "One" is left out: it is also a pronoun. */
const NUMBER_WORDS =
  /\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|hundreds|thousand|thousands|million|millions|billion|dozen|dozens)\b/gi;

/** The speaker is one salesperson. "We", "our" and the company name would be a claim about Capzy. */
const SPEAKS_FOR_CAPZY =
  /\b(capzy|we|we'(ll|re|ve|d)|our|ours|us|guarantee\w*|promise\w*|commission|free)\b/i;

const OPEN_QUESTION = /\b(what|how|where|who|which)\b/i;
const CLOSED_START =
  /^(do|does|did|is|are|was|were|can|could|would|will|have|has|should|might|may)\b/i;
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
 * Checks one answer of the model against the saved pages. Pure. The reason of a refusal is given
 * back to the model once, so it names the word or the rule.
 */
export function verifyOpeningLine(answer: Record<string, unknown>, pages: SavedPage[]): LineCheck {
  const parsed = Answer.safeParse(answer);
  if (!parsed.success) return refuse("the answer needs a quote and a line, both as text");

  const quoteText = normaliseWhitespace(parsed.data.quote);
  if (quoteText.length < LIMITS.minQuoteChars || quoteText.length > LIMITS.maxQuoteChars)
    return refuse(
      `the quote must have ${LIMITS.minQuoteChars} to ${LIMITS.maxQuoteChars} characters`,
    );
  const found = findQuote(quoteText, parsed.data.page, pages);
  if (!found) return refuse("the quote is not an exact piece of a saved page of this firm");
  if (addressesTheReader(found.quote))
    return refuse("the quote speaks to the reader instead of describing the firm");

  const line = normaliseWhitespace(parsed.data.line);
  if (line.length < LIMITS.minLineChars || line.length > LIMITS.maxLineChars)
    return refuse(
      `the line must have ${LIMITS.minLineChars} to ${LIMITS.maxLineChars} characters, it has ${line.length}`,
    );
  if (!line.endsWith("?")) return refuse("the line must end with a question mark");
  if (DASH.test(line)) return refuse("the line must not contain a dash");
  if (DOUBLE_QUOTE.test(line))
    return refuse("the line must not contain quotation marks: the quote is shown under it");

  const spoken = plain(line);
  const sentences = spoken.match(/[^.!?]+[.!?]+/g)?.map((s) => s.trim()) ?? [];
  if (sentences.length !== 2 || sentences.join(" ").length !== spoken.length)
    return refuse("the line must be exactly two sentences: a statement, then a question");
  const [statement, question] = sentences;
  if (!statement.endsWith(".")) return refuse("the first sentence must be a plain statement");
  if (!OPEN_QUESTION.test(question) || CLOSED_START.test(question))
    return refuse("the second sentence must be an open question (what, how, where, who, which)");

  const speaksFor = spoken.match(SPEAKS_FOR_CAPZY);
  if (speaksFor)
    return refuse(
      `the line must not speak for Capzy or promise anything (found "${speaksFor[0]}")`,
    );

  const quoteWords = new Set(tokens(found.quote).map((w) => w.toLowerCase().replace(/'s$/, "")));
  const quoteStems = [...quoteWords].map(stem);

  // Numbers, as figures or as words, and money or percent signs: only what the quote prints.
  const quoteFigures: string[] = found.quote.match(/\d+/g) ?? [];
  for (const figure of spoken.match(/\d+/g) ?? [])
    if (!quoteFigures.includes(figure)) return refuse(`the number ${figure} is not in the quote`);
  for (const word of spoken.match(NUMBER_WORDS) ?? [])
    if (!quoteWords.has(word.toLowerCase()))
      return refuse(`the number "${word}" is not in the quote`);
  for (const sign of spoken.match(/[£$€%]/g) ?? [])
    if (!found.quote.includes(sign)) return refuse(`"${sign}" is not in the quote`);

  // On a website "you" is the firm's client. Said aloud to the accountant it would be the accountant.
  const mixedUp = statement.match(
    /\blike you\b|\byour (?!website|site|page|pages|clients?|team|firm|practice|own)\w+/i,
  );
  if (mixedUp)
    return refuse(
      `in the first sentence "${mixedUp[0]}" would mean the accountant: say "your clients" or "their"`,
    );

  const parts: [string, Set<string>, string][] = [
    [statement, FRAME_WORDS, "the first sentence"],
    [question, ASKING_WORDS, "the question"],
  ];
  for (const [sentence, allowed, what] of parts) {
    const list = tokens(sentence);
    for (const [index, word] of list.entries()) {
      const lower = word.toLowerCase();
      // A name: a capital letter inside a sentence. Only names the quote prints may be said.
      if (index > 0 && /^[A-Z]/.test(word) && !/^I('|$)/.test(word) && !quoteWords.has(lower))
        return refuse(`the name "${word}" is not in the quote`);
      if (lower.length < 3 && !/^[A-Z]{2}$/.test(word)) continue;
      if (allowed.has(lower) || allowed.has(lower.replace(/'.*$/, ""))) continue;
      if (inQuote(word, quoteWords, quoteStems)) continue;
      return refuse(
        `${what} says "${word}", which the quote does not say: use the words of the quote`,
      );
    }
  }
  return { ok: true, quote: found.quote, line, page: found.page };
}
