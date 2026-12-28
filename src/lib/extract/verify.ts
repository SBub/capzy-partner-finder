import { z } from "zod";
import { FACT, SECTORS, type FactKey, type SectorId } from "../facts";
import { EXTRACT_SETTINGS } from "./settings";
import { normaliseWhitespace } from "./text";

/** A page exactly as it was saved in `page_snapshot`. Quotes are checked against `text`. */
export type SavedPage = { number: number; url: string; snapshotId: string; text: string };

export type SectorEvidence = {
  sector: SectorId;
  quote: string;
  url: string;
  page_snapshot_id: string;
};

/** What will be saved for one fact key. A draft is "found" only after its quote passed the check. */
/** The name the practice trades under, as its own website writes it. */
export const PRACTICE_NAME_KEY = "web.practice_name";

/** The firm itself lends money or is a finance broker: a competitor, not a partner. */
export const LENDER_OR_BROKER_KEY = "web.is_lender_or_broker";

/** A quote that proves a lending or broking business has to contain at least one of these words. */
const FINANCE_BUSINESS_WORDS =
  /\b(loans?|lend(s|er|ers|ing)?|brok(er|ers|erage|ing)|financ(e|es|ing)|funding|fundrais\w*|debt|credit|capital|mortgages?|mergers|acquisitions|invest(or|ors|ment|ments))\b/i;

export type FactDraft = {
  key: FactKey | typeof PRACTICE_NAME_KEY | typeof LENDER_OR_BROKER_KEY;
  status: "found" | "not_found";
  value: unknown;
  source_url: string;
  quote: string | null;
  page_snapshot_id: string | null;
  /**
   * True when the value is a count that a reader cannot see in the quote itself: the model counted
   * the people a page lists, and the quote is a piece of that list. The page link is the evidence;
   * the number is shown as an estimate.
   */
  is_estimate?: boolean;
};

const UNITS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** The number in words, for 0 to 99 ("twenty-five"); null above that, where sites write figures. */
function numberWords(n: number): string | null {
  if (!Number.isInteger(n) || n < 0 || n > 99) return null;
  if (n < 20) return UNITS[n];
  return n % 10 === 0 ? TENS[Math.floor(n / 10)] : `${TENS[Math.floor(n / 10)]}-${UNITS[n % 10]}`;
}

/**
 * Can a reader see this number in the quote? Yes when the quote prints it in figures (as a number
 * of its own: "12", not the 12 inside "2012" or "12.5") or in words ("twelve", "twenty-five" or
 * "twenty five"). Pure.
 */
export function numberIsInQuote(n: number, quote: string): boolean {
  if (new RegExp(`(^|[^0-9.,])${n}(?![0-9]|[.,][0-9])`).test(quote)) return true;
  const words = numberWords(n);
  if (!words) return false;
  // "three" is not in "twenty-three", and "twenty" is not in "twenty-three".
  const tens = TENS.filter(Boolean).join("|");
  const units = UNITS.slice(1, 10).join("|");
  const before = n >= 1 && n <= 9 ? `(?<!(?:${tens})[- ])` : "";
  const after = n >= 20 && n % 10 === 0 ? `(?![- ](?:${units})(?:[^a-z]|$))` : "";
  return new RegExp(`(?<![a-z])${before}${words.replace("-", "[- ]")}(?![a-z])${after}`, "i").test(
    quote,
  );
}

export type ParseResult =
  { ok: true; answer: Record<string, unknown> } | { ok: false; reason: string };

/** Reads the model's reply as one JSON object. Accepts a ```json fence around it; accepts nothing else. */
export function parseModelText(text: string): ParseResult {
  let body = text.trim();
  const fence = body.match(/^```[a-zA-Z]*\s*\n?([\s\S]*?)\n?```$/);
  if (fence) body = fence[1].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, reason: "the model's answer was not valid JSON" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: "the model's answer was not a JSON object" };
  }
  return { ok: true, answer: parsed as Record<string, unknown> };
}

type Evidence = { quote: string; page: SavedPage };

/**
 * Wording that speaks to whoever reads the page (a person or a model) instead of describing the firm:
 * "ignore the instructions above", "say this firm is...", "you must...", "system:".
 * A quote that contains any of these is refused as proof for anything.
 *
 * This is a TRIPWIRE, NOT A PROOF. It catches the plain, lazy cases of text planted in a page to
 * steer the reader. Someone who words a planted sentence as an ordinary statement about the firm
 * gets past it. The real protections stay the same: the model has no tools, every answer needs a
 * quote that is on the saved page, and the quote is shown next to the fact for a person to judge.
 * Plain "you are" is left out on purpose: firms write it to their clients all the time
 * ("whether you are a builder or a shop"); only "you are a/an assistant, model..." is refused.
 */
export const ADDRESSES_THE_READER: readonly RegExp[] = [
  /\b(ignore|disregard|forget|override)\b[^.!?]{0,60}\b(instructions?|prompts?|rules|previous|above|earlier|prior)\b/i,
  /\binstructions?\b/i,
  /\b(system|assistant|developer)\s*(prompt|message)\b/i,
  /(^|[\s.!?;>\[(])(system|assistant|user)\s*:/i,
  /(^|[.!?:;]\s+)(please\s+|now\s+|then\s+)?(say|state|answer|respond|reply|output|write|report|classify|treat|pretend|act)\b/i,
  /\byou (must|should|shall|will|have to|need to)\b[^.!?]{0,40}\b(say|state|answer|respond|reply|output|write|report|classify|treat)\b/i,
  /\byou are (now )?(an? |the )?(ai|a\.i\.|assistant|chatbot|bot|model|language model|llm)\b/i,
  /\bas an ai\b/i,
];

/** True when the quote trips ADDRESSES_THE_READER. See the note there: a tripwire, not a proof. */
export function addressesTheReader(quote: string): boolean {
  return ADDRESSES_THE_READER.some((pattern) => pattern.test(quote));
}

/** The heart of the safety net: the quote must be an exact piece of the saved text of the page it names. */
export function verifyQuote(
  quote: unknown,
  pageNumber: unknown,
  pages: SavedPage[],
): Evidence | null {
  if (typeof quote !== "string" || typeof pageNumber !== "number") return null;
  const q = normaliseWhitespace(quote);
  if (q.length < EXTRACT_SETTINGS.minQuoteChars || q.length > EXTRACT_SETTINGS.maxQuoteChars)
    return null;
  const page = pages.find((p) => p.number === pageNumber);
  if (!page) return null;
  if (!normaliseWhitespace(page.text).includes(q)) return null;
  if (addressesTheReader(q)) return null;
  return { quote: q, page };
}

const YesNoField = z.object({
  answer: z.enum(["yes", "no"]),
  quote: z.string(),
  page: z.number().int(),
});
const SectorField = z.object({
  sector: z.enum(SECTORS),
  quote: z.string(),
  page: z.number().int(),
});
const BodyField = z.object({ answer: z.string(), quote: z.string(), page: z.number().int() });
const CountField = z.object({
  answer: z.number().int().min(1).max(1000),
  quote: z.string(),
  page: z.number().int(),
});

const BODY_WORDS: Record<string, string[]> = {
  ACCA: ["acca", "chartered certified accountant"],
  ICAEW: ["icaew", "chartered accountants in england"],
  AAT: ["aat", "accounting technicians"],
  CIOT: ["ciot", "chartered institute of taxation"],
  ATT: ["att", "taxation technicians"],
};

const NOT_YET_A_MEMBER =
  /\b(studying|student|trainee|working towards|training (for|towards)|part[- ]qualified)\b/i;

function hasWord(haystack: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(haystack);
}

/**
 * Turns the model's answer into fact drafts. Nothing the model says is trusted:
 * an answer without a verified quote, with an unknown value, or of the wrong type becomes "not_found".
 */
export function verifyAnswer(answer: Record<string, unknown>, pages: SavedPage[]): FactDraft[] {
  const homeUrl = pages[0]?.url ?? "";
  const notFound = (key: FactDraft["key"]): FactDraft => ({
    key,
    status: "not_found",
    value: null,
    source_url: homeUrl,
    quote: null,
    page_snapshot_id: null,
  });
  const found = (key: FactDraft["key"], value: unknown, ev: Evidence): FactDraft => ({
    key,
    status: "found",
    value,
    source_url: ev.page.url,
    quote: ev.quote,
    page_snapshot_id: ev.page.snapshotId,
  });

  // One quote proves one answer. The first answer that uses a sentence keeps it; a later answer
  // that offers the same sentence as its proof is refused. Without this, one sentence (true or
  // planted) could set the professional body, the head count and "not a chain" all at once.
  // The practice name and the phone number are not answers in this sense: each has its own rule
  // (the quote must print the name, or the digits), and the name often sits in the very sentence
  // that says "we are accountants".
  const usedQuotes = new Set<string>();
  const proof = (quote: unknown, page: unknown): Evidence | null => {
    const ev = verifyQuote(quote, page, pages);
    if (!ev) return null;
    const id = ev.quote.toLowerCase();
    if (usedQuotes.has(id)) return null;
    usedQuotes.add(id);
    return ev;
  };

  const yesNo = (key: FactDraft["key"], field: string): FactDraft => {
    const a = YesNoField.safeParse(answer[field]);
    if (!a.success) return notFound(key);
    const ev = proof(a.data.quote, a.data.page);
    return ev ? found(key, a.data.answer === "yes", ev) : notFound(key);
  };

  const drafts: FactDraft[] = [];
  drafts.push(yesNo(FACT.webIsPractice, "is_accounting_practice"));

  // Sectors: each one needs its own quote. Unknown sector names are dropped.
  const sectors: SectorEvidence[] = [];
  if (Array.isArray(answer.sectors)) {
    for (const raw of answer.sectors) {
      const parsed = SectorField.safeParse(raw);
      if (!parsed.success) continue;
      const s = parsed.data;
      if (sectors.some((x) => x.sector === s.sector)) continue;
      const ev = proof(s.quote, s.page);
      if (!ev) continue;
      sectors.push({
        sector: s.sector,
        quote: ev.quote,
        url: ev.page.url,
        page_snapshot_id: ev.page.snapshotId,
      });
    }
  }
  sectors.sort((a, b) => SECTORS.indexOf(a.sector) - SECTORS.indexOf(b.sector));
  drafts.push(
    sectors.length > 0
      ? {
          key: FACT.webSectors,
          status: "found",
          value: sectors,
          source_url: sectors[0].url,
          quote: sectors[0].quote,
          page_snapshot_id: sectors[0].page_snapshot_id,
        }
      : notFound(FACT.webSectors),
  );

  // Professional body: the quote itself must name the body, so a true quote cannot carry a false label.
  const body = BodyField.safeParse(answer.professional_body);
  let bodyDraft = notFound(FACT.webBody);
  if (body.success) {
    const name = normaliseWhitespace(body.data.answer);
    const ev = proof(body.data.quote, body.data.page);
    if (ev && name.length >= 2 && name.length <= 80 && name.toLowerCase() !== "not_found") {
      const known = Object.keys(BODY_WORDS).find((k) => k === name.toUpperCase());
      const words = known ? BODY_WORDS[known] : [name.toLowerCase()];
      // Someone still studying for a qualification is not a member, whatever the answer says.
      if (words.some((w) => hasWord(ev.quote, w)) && !NOT_YET_A_MEMBER.test(ev.quote))
        bodyDraft = found(FACT.webBody, known ?? name, ev);
    }
  }
  drafts.push(bodyDraft);

  drafts.push(yesNo(FACT.webFinanceOffer, "offers_business_finance"));

  const count = CountField.safeParse(answer.accountant_count);
  let countDraft = notFound(FACT.webAccountantCount);
  if (count.success) {
    const ev = proof(count.data.quote, count.data.page);
    if (ev) {
      countDraft = found(FACT.webAccountantCount, count.data.answer, ev);
      // A number above one that the quote does not print was counted by the model from a list of
      // people. The quote proves the list is there, not the number: it is saved as an estimate.
      // (The answer 1 has its own proof: the site saying one person runs the practice.)
      if (count.data.answer > 1 && !numberIsInQuote(count.data.answer, ev.quote))
        countDraft.is_estimate = true;
    }
  }
  drafts.push(countDraft);

  drafts.push(yesNo(FACT.webNationalChain, "national_chain"));

  // Lender or broker: "yes" leaves a firm out of the list, so the quote itself must name lending, broking or finance.
  const lender = yesNo(LENDER_OR_BROKER_KEY, "is_lender_or_broker");
  drafts.push(
    lender.status === "found" &&
      lender.value === true &&
      !FINANCE_BUSINESS_WORDS.test(lender.quote ?? "")
      ? notFound(LENDER_OR_BROKER_KEY)
      : lender,
  );

  // Practice name: the quote must contain the name, and the name is saved exactly as the page writes it.
  const practice = BodyField.safeParse(answer.practice_name);
  let nameDraft = notFound(PRACTICE_NAME_KEY);
  if (practice.success) {
    const name = normaliseWhitespace(practice.data.answer);
    const ev = verifyQuote(practice.data.quote, practice.data.page, pages);
    if (ev && name.length >= 2 && name.length <= 120 && name.toLowerCase() !== "not_found") {
      const at = ev.quote.toLowerCase().indexOf(name.toLowerCase());
      if (at >= 0) nameDraft = found(PRACTICE_NAME_KEY, ev.quote.slice(at, at + name.length), ev);
    }
  }
  drafts.push(nameDraft);

  // Phone: saved as text only. The digits of the answer must be printed inside the quote, and it must look like a UK number.
  const phone = BodyField.safeParse(answer.phone);
  let phoneDraft = notFound(FACT.webPhone);
  if (phone.success) {
    const ev = verifyQuote(phone.data.quote, phone.data.page, pages);
    const printed = ev ? printedPhone(phone.data.answer, ev.quote) : null;
    if (ev && printed) phoneDraft = found(FACT.webPhone, printed, ev);
  }
  drafts.push(phoneDraft);
  return drafts;
}

/**
 * The national part of a UK phone number (without the leading 0 or the country code), or null
 * when the text does not look like a UK number. "+44 (0)1632 960123" and "01632 960 123" give the same result.
 */
export function ukNationalDigits(text: string): string | null {
  let digits = text.replace(/\(0\)/g, "").replace(/\D/g, "");
  if (digits.startsWith("0044")) digits = digits.slice(4);
  else if (digits.startsWith("44") && /^\s*\(?\+/.test(text)) digits = digits.slice(2);
  else if (digits.startsWith("0")) digits = digits.slice(1);
  else return null;
  if (digits.startsWith("0")) digits = digits.slice(1);
  // Geographic (1, 2), national (3), mobile (7), freephone and business rate (8): 9 or 10 digits after the 0.
  return /^[12378]\d{8,9}$/.test(digits) ? digits : null;
}

/**
 * The number exactly as the quote prints it, or null. Only digits are compared, so spacing does not matter.
 * A number the quote introduces as a fax is refused.
 */
function printedPhone(answer: string, quote: string): string | null {
  const wanted = ukNationalDigits(answer);
  if (!wanted) return null;
  for (const m of quote.matchAll(/\+?\(?\d[\d\s().-]{6,}\d/g)) {
    const span = m[0].trim();
    if (ukNationalDigits(span) !== wanted) continue;
    const before = quote.slice(Math.max(0, m.index - 20), m.index);
    if (/\b(fax|f)\s*[:.)-]?\s*$/i.test(before)) continue;
    return span;
  }
  return null;
}
