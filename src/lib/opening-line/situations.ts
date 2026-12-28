/**
 * The question of an opening line is put together here, by code, never by the model.
 *
 * Each entry is a kind of client and a funding situation that is typical for that kind of business.
 * The situations are general knowledge about a sector, written by us. They say nothing about the
 * firm: the firm's part of the line is the first sentence, which may only repeat its own website.
 * An entry may be used only when the quote itself contains one of its trigger words, so "one of your
 * construction clients" is never said to a firm whose quote does not mention construction.
 *
 * The model picks the quote and one key. Code checks the key against the quote and writes the
 * question: "When <who> <what happens>, <closing>".
 */
export type Situation = {
  key: string;
  /** For the prompt: what kind of quote this entry is for. */
  about: string;
  /** The entry may be used only when the quote matches this. */
  triggers: RegExp;
  /** How the clients are named in the question. */
  who: string;
  /** What typically happens to such a client, after `who`. One is chosen per firm. */
  happens: string[];
};

export const SITUATIONS: Situation[] = [
  {
    key: "construction",
    about: "builders, construction, subcontractors, trades, the Construction Industry Scheme",
    triggers:
      /\b(construction|builders?|building (contractors?|trades?)|subcontractors?|cis|trades(people|men)?)\b/i,
    who: "one of your construction clients",
    happens: [
      "has to buy materials before the customer pays",
      "is waiting to be paid for a finished job",
    ],
  },
  {
    key: "licensed_trade",
    about: "pubs, bars, publicans, licensees, the licensed trade",
    triggers: /\b(licensed|licensees?|publicans?|victuallers?|public houses?|pubs?|bars)\b/i,
    who: "one of your licensed trade clients",
    happens: ["needs stock or a refit before the busy season", "wants to take on another pub"],
  },
  {
    key: "hospitality",
    about: "restaurants, cafes, takeaways, hotels, catering, hospitality",
    triggers: /\b(hospitality|restaurants?|caf[eé]s?|takeaways?|hotels?|catering|caterers?)\b/i,
    who: "one of your hospitality clients",
    happens: ["needs to refit a kitchen or replace equipment", "has a quiet season to get through"],
  },
  {
    key: "property",
    about: "landlords, property developers, property investors, lettings",
    triggers: /\b(landlords?|property|properties|developers?|buy[- ]to[- ]let|lettings?)\b/i,
    who: "one of your property clients",
    happens: [
      "needs to move quickly on a purchase or a refurbishment",
      "finds a property and the bank is too slow",
    ],
  },
  {
    key: "start_ups",
    about: "start-ups, new businesses, people starting a business",
    triggers:
      /\b(start[- ]?ups?|new (or \w+ )?(business|businesses|companies)|starting (up|a business|out))\b/i,
    who: "one of the start-ups you look after",
    happens: ["is too new for a bank to lend to", "needs money before it has accounts to show"],
  },
  {
    key: "healthcare",
    about: "doctors, dentists, pharmacies, opticians, vets, care providers, healthcare",
    triggers:
      /\b(healthcare|medical|dentists?|dental|pharmac(y|ies|ists?)|opticians?|doctors?|gps?|veterinary|vets?|care (homes?|providers?)|homecare)\b/i,
    who: "one of your healthcare clients",
    happens: ["wants to buy equipment or a practice", "needs to refit a surgery or a clinic"],
  },
  {
    key: "creators",
    about: "creators, influencers, people who earn online",
    triggers: /\b(creators?|influencers?|digital entrepreneurs?|youtubers?|streamers?)\b/i,
    who: "one of the creators you look after",
    happens: [
      "has irregular income and a bank says no",
      "has a strong year but no long record to show a bank",
    ],
  },
  {
    key: "self_employed",
    about: "sole traders, freelancers, contractors, the self-employed",
    triggers: /\b(sole[- ]traders?|freelancers?|freelance|self[- ]employed|contractors?)\b/i,
    who: "one of your self-employed clients",
    happens: [
      "has irregular income and a bank says no",
      "needs money and has only a short record to show a bank",
    ],
  },
  {
    key: "manufacturing",
    about: "manufacturers, engineering businesses",
    triggers: /\b(manufactur\w+|engineering|engineers?)\b/i,
    who: "one of your manufacturing clients",
    happens: ["needs new machinery", "wins a big order and has to buy materials first"],
  },
  {
    key: "transport",
    about: "haulage, couriers, taxis, logistics, transport",
    triggers: /\b(transport|haulage|hauliers?|couriers?|taxis?|logistics|drivers?)\b/i,
    who: "one of your transport clients",
    happens: ["needs a van or another vehicle", "has to replace a vehicle sooner than planned"],
  },
  {
    key: "retail",
    about: "shops, retailers, online sellers",
    triggers: /\b(retail|retailers?|shops?|e-?commerce|online (stores?|sellers?|retailers?))\b/i,
    who: "one of your retail clients",
    happens: ["needs to buy stock before the busy season", "wants to open a second shop"],
  },
  {
    key: "motor_trade",
    about: "garages, the motor trade, workshops",
    triggers: /\b(garages?|motor trade|workshops?|mechanics?)\b/i,
    who: "one of your motor trade clients",
    happens: ["needs new equipment for the workshop", "has to buy stock before it can sell it"],
  },
  {
    key: "recruitment",
    about: "recruitment and staffing agencies",
    triggers: /\b(recruitment|recruiters?|staffing)\b/i,
    who: "one of your recruitment clients",
    happens: [
      "has to pay its workers before its customers pay",
      "takes on a big contract and the wages come first",
    ],
  },
  {
    key: "professional_services",
    about: "solicitors, architects, consultants, agencies, professional practices",
    triggers:
      /\b(solicitors?|architects?|consultants?|consultanc(y|ies)|agencies|professional (services|practices|firms))\b/i,
    who: "one of your professional clients",
    happens: ["is waiting months to be paid for finished work", "has a large tax bill to cover"],
  },
  {
    key: "farming",
    about: "farms and agriculture",
    triggers: /\b(farms?|farmers?|farming|agricultur\w+)\b/i,
    who: "one of your farming clients",
    happens: ["needs new machinery or more land", "has to get through to harvest"],
  },
  {
    key: "cash_flow",
    about: "cash flow, forecasts, budgets, management accounts",
    triggers: /\b(cash ?flow|forecasts?|forecasting|budgets?|budgeting|management accounts?)\b/i,
    who: "a forecast for one of your clients",
    happens: ["shows a gap", "shows the cash running short"],
  },
  {
    key: "plans_and_deals",
    about: "business plans, buying or selling a business, exit and succession",
    triggers:
      /\b(business plans?|business planning|exit|succession|acquisitions?|buying (or selling )?a business|selling (a|your) business)\b/i,
    who: "one of your clients",
    happens: [
      "wants to buy a business or buy out a partner",
      "has a plan that needs money to start",
    ],
  },
  {
    key: "growth",
    about: "growing, scaling or ambitious businesses",
    triggers: /\b(grow|grows|growing|growth|scale|scales|scaling|ambitious|expand\w*)\b/i,
    who: "one of your growing clients",
    happens: [
      "wants to grow faster than its cash allows",
      "wins a bigger order than it can pay for up front",
    ],
  },
  {
    key: "owner_managed",
    about: "owner-managed and family businesses",
    triggers: /\b(owner[- ]managed|family[- ](business|businesses|owned|run))\b/i,
    who: "one of your owner-managed clients",
    happens: [
      "wants to grow faster than its cash allows",
      "has to buy out a partner or a family member",
    ],
  },
  {
    key: "small_business",
    about: "small businesses, SMEs, local businesses, limited companies, with no sector named",
    triggers:
      /\b(small (and medium([- ]sized)? )?(business|businesses|companies)|smes?|local (business|businesses)|limited companies)\b/i,
    who: "one of your small business clients",
    happens: [
      "has a tax bill and a slow month at the same time",
      "needs money sooner than a bank can decide",
    ],
  },
  {
    key: "raises_finance",
    about: "the firm itself helps with funding: loans, lenders, banks, brokers, raising finance",
    triggers:
      /\b(financ(e|es|ing)|funding|funds|loans?|lenders?|banks?|brokers?|capital|mortgages?|invest(or|ors|ment))\b/i,
    who: "one of your clients",
    happens: [
      "needs funding and the usual lender says no",
      "needs something outside what you already arrange",
    ],
  },
];

/**
 * For a firm whose website says it already helps clients raise finance, the question is never
 * "what happens when a client needs money": it asks about what falls outside what the firm does.
 * Used with the `who` of the chosen entry.
 */
export const ALREADY_RAISES_FINANCE = [
  "needs funding and the bank or the usual lender says no",
  "needs something outside what you already arrange",
];

/** How the question ends. Each is open: it cannot be answered with yes or no. */
export const CLOSINGS = [
  "what do you usually suggest?",
  "who helps them find the money?",
  "where do they go first?",
  "what happens next?",
];

export const SITUATION_KEYS = SITUATIONS.map((s) => s.key);

export function situationFor(key: unknown): Situation | null {
  return SITUATIONS.find((s) => s.key === key) ?? null;
}

/** The entries the quote supports: those with a trigger word in it. */
export function situationsInQuote(quote: string): Situation[] {
  return SITUATIONS.filter((s) => s.triggers.test(quote));
}

/** A small stable number from a text (FNV-1a), so the same firm always gets the same wording. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * The question for one firm. Pure: the same situation and seed (the firm's id) give the same
 * question, and different firms are spread over the phrasings and the closings.
 */
export function buildQuestion(
  situation: Situation,
  seed: string,
  alreadyRaisesFinance = false,
): string {
  const h = hash(seed);
  const options = alreadyRaisesFinance ? ALREADY_RAISES_FINANCE : situation.happens;
  // A forecast cannot "need funding": for a finance firm the clients themselves are named.
  const who =
    alreadyRaisesFinance && situation.key === "cash_flow" ? "one of your clients" : situation.who;
  const happens = options[h % options.length];
  const closing = CLOSINGS[Math.floor(h / 7) % CLOSINGS.length];
  return `When ${who} ${happens}, ${closing}`;
}
