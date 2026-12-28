import type { ScriptContent } from "../contracts";

const PARTNER_PAGE = "https://capzy.com/partners/apply";

/** Where the ACCA rule on commission was read. */
const ACCA_RULE_SOURCE_URL =
  "https://www.accaglobal.com/content/dam/ACCA_Global/Members/members-in-practice/members-in-practice/Accounting-to-clients-for-commissions-and-fees-1-Jul-2025.pdf";

/** Shown on the call sheet when the firm's body is ACCA. */
export const ACCA_NOTE =
  "ACCA member. They can accept commission if the client agrees in writing. If they ask, say: ACCA suggests putting this in the engagement letter your client signs. Please check with ACCA.";
/** Shown for every other body: their rules have not been read yet. */
export const OTHER_BODY_NOTE = "Ask them, rules differ.";
export const BODY_NOT_FOUND_NOTE =
  "Professional body not found on the firm's website. Ask them which body they belong to; the rules on commission differ.";

/** One step of the script as it is stored: `text` is what the screen prints, the other fields say what each part is. */
export type StoredStep = {
  /** Stable name of the step. Screens and notes refer to it; it never changes when the wording does. */
  id: string;
  title: string;
  /** The words to say in double quotes, followed by the instruction if there is one. */
  text: string;
  /** The words to say, one entry per line, without quotes. Placeholders such as [name] stay as they are. */
  say: string[];
  /** What the salesperson does in the tool, when the step changes that. Never a stage direction. */
  instruction?: string;
  /** The step only applies in this case. */
  when?: string;
};

/** The line for a receptionist or assistant. It is a side branch at the start of a call, not a numbered step. */
export type StoredGatekeeper = StoredStep & {
  /** The words to say when we know no name to ask for. */
  sayWithoutName: string[];
  instructionWithoutName: string;
};

export type StoredScript = Omit<ScriptContent, "steps"> & {
  steps: StoredStep[];
  gatekeeper: StoredGatekeeper;
};

const step = (
  id: string,
  title: string,
  say: string[],
  extra: { instruction?: string; when?: string } = {},
): StoredStep => ({
  id,
  title,
  text: [...say.map((line) => `"${line}"`), ...(extra.instruction ? [extra.instruction] : [])].join(
    " ",
  ),
  say,
  ...extra,
});

/**
 * Script version 1: the starting point, to be corrected by real calls.
 * Every line is something the salesperson can keep: answers about Capzy use only what its public pages say.
 * Where only Capzy can answer, the sheet says so.
 */
export const SCRIPT_V1: StoredScript = {
  gatekeeper: {
    ...step("gatekeeper", "If someone else answers", ["Could I speak to [name], please?"], {
      when: "If a receptionist or assistant answers",
      instruction: "Do not pitch. Ask for the person by name.",
    }),
    sayWithoutName: ["Who looks after services for your business clients?"],
    instructionWithoutName: "Do not pitch. Ask for that person.",
  },
  steps: [
    step("who_and_why", "Who and why", [
      "Hi [name], it's [me] from Capzy. We help small businesses find finance. I'm calling because [true reason from the firm's sheet].",
    ]),
    step("permission", "Permission", [
      "I know January is busy. Do you have two minutes, or should I call in February?",
    ]),
    step(
      "recording",
      "Recording, before it starts",
      [
        "I'd like to record this call, so we can improve how we explain this. We delete the recording within 90 days. Is that OK? If not, we'll carry on without it.",
      ],
      { instruction: "If no: do not record." },
    ),
    step("trust", "Lead with trust", [
      "Your clients trust you. With us they see a page in your own brand, and we do the work behind it.",
    ]),
    step("question", "Question", [
      "When a client needs money for equipment or a tax bill, what do you do today?",
    ]),
    step("offer", "Offer", [
      "You introduce the client, and we speak to the lenders and do the paperwork. It's free to join, and you earn a share of our commission when the client gets funded.",
    ]),
    step("next_step", "Small next step", [
      "Could we book 15 minutes this week, so I can show you how it would work for your clients?",
    ]),
    step(
      "not_interested",
      "If not interested",
      ["Thank you. Would you like me not to call again?"],
      {
        when: "If they are not interested",
        instruction: "If yes: mark the firm as do not contact.",
      },
    ),
  ],
  doubts: [
    {
      id: "client_trust",
      doubt: "I could damage my client's trust",
      answer: "A named funding assistant on every deal, no obligation to borrow",
      sourceUrl: "https://capzy.com/about",
    },
    {
      id: "extra_work",
      doubt: "It's extra work",
      answer: "Capzy speaks to the client and lenders and does the paperwork",
      sourceUrl: PARTNER_PAGE,
    },
    {
      id: "cost",
      doubt: "Does it cost anything?",
      answer: "0 GBP to join, no platform fees, no minimum volume, no exclusivity",
      sourceUrl: PARTNER_PAGE,
    },
    {
      id: "earnings",
      doubt: "How much would I earn?",
      answer:
        "A share of the commission. Their page shows 350 GBP per funded customer as an illustration, not guaranteed",
      sourceUrl: PARTNER_PAGE,
    },
    {
      id: "credit_score",
      doubt: "Will it hurt my client's credit score?",
      answer: "Getting started doesn't affect it",
      sourceUrl: PARTNER_PAGE,
    },
    {
      id: "commission_allowed",
      doubt: "Am I allowed to take commission?",
      answer:
        "Follow your professional body. ACCA members need the client's written consent to keep it, and must report it to the client. We can't advise on this",
      sourceUrl: ACCA_RULE_SOURCE_URL,
    },
    {
      id: "fca",
      doubt: "Are you FCA authorised?",
      answer:
        'CAPZY MUST ANSWER. The pages we read show ICO registration and "credit broker, not a lender"; we did not see an FCA number there. Do not guess',
      sourceUrl: PARTNER_PAGE,
      needsCapzy: true,
    },
    {
      id: "other_broker",
      doubt: "I already use another broker",
      answer: "No exclusivity. Ask what works well and what doesn't",
      sourceUrl: PARTNER_PAGE,
    },
    {
      id: "new_company",
      doubt: "You're new. Who else uses you?",
      answer:
        "Be honest: Capzy started in 2026. Offer to start with one client. CAPZY to give a real client story",
    },
    {
      id: "percentage",
      doubt: "What percentage do I get?",
      answer: "CAPZY MUST ANSWER. Competitors show 10-30%",
      needsCapzy: true,
    },
  ],
  // Moved to `gatekeeper`, at the start of the call. Kept empty so that nothing prints it at the end.
  whenIfSomeoneElseAnswers: "",
};

/** List rules version 1: 10 solo and 10 small teams, all sectors equal, no minimum estimate. */
export const LIST_RULES_V1 = {
  soloCount: 10,
  teamCount: 10,
  sectorWeights: {
    construction: 1,
    hospitality: 1,
    retail: 1,
    manufacturing: 1,
    workshops_garages: 1,
    healthcare: 1,
    professional_services: 1,
    transport_logistics: 1,
    recruitment: 1,
  },
  minClientEstimate: null,
  groupSize: 20,
};

/** The phone rule in plain words, as shown under "How we chose". */
export const PHONE_RULE_TEXT =
  "A firm is in the 20 only if we found a phone number for it, on its own website or its Google Maps listing. Firms we could not find a number for are listed separately under 'Number needed'.";

/**
 * List rules version 2: version 1 plus the phone rule. Version 1 stays in the database as it was;
 * lists made under it keep pointing to it.
 */
export const LIST_RULES_V2 = {
  ...LIST_RULES_V1,
  needsPhone: true,
  notes: [PHONE_RULE_TEXT],
};

/** The finance rule in plain words, as shown under "How we chose". */
export const FINANCE_RULE_TEXT =
  "A firm is left out only if it is itself a lender or a finance broker. A firm whose website says it helps clients raise or arrange finance stays in the list and is marked: its clients already ask it for finance.";

/** List rules version 3: version 2 with the finance rule narrowed to lenders and brokers. Earlier versions stay as they were. */
export const LIST_RULES_V3 = {
  ...LIST_RULES_V2,
  financeOfferLeavesOut: false,
  notes: [PHONE_RULE_TEXT, FINANCE_RULE_TEXT],
};

export const LARGER_FIRM_RULE_TEXT =
  "A larger firm is not left out. It competes with the small teams for the team places, in the same order, and its place is saved and shown as 'Larger firm', never as a small team.";
/** A rule change is a new version, never an edit: version 4 gives a larger firm its own, truthful label in the list. */
export const LIST_RULES_V4 = {
  ...LIST_RULES_V3,
  largerFirmOwnSlot: true,
  notes: [PHONE_RULE_TEXT, FINANCE_RULE_TEXT, LARGER_FIRM_RULE_TEXT],
};
