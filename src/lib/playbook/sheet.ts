import type { CallSheet, ScriptContent } from "../contracts";
import { FACT, SECTOR_LABEL, SECTORS, type FactRow, type SectorId } from "../facts";
import { ACCA_NOTE, BODY_NOT_FOUND_NOTE, OTHER_BODY_NOTE, SCRIPT_V1 } from "./script-v1";

export type SheetFirm = {
  id: string;
  name: string;
  company_number: string | null;
  legal_form: string | null;
  size_label?: string | null;
  /** How many other companies at the same address are run by the same people (one practice, several companies). */
  siblings?: number;
};

const TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "prof", "sir", "dame"]);

function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\s'-]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length > 0 && !TITLES.has(t));
}

/** Two spellings of one person: "SURNAME, First Middle" and "Mr First Surname" both match. */
export function samePerson(a: string, b: string): boolean {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (ta.length < 2 || tb.length < 2) return false;
  const [small, large] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  return small.every((t) => large.includes(t));
}

/** The first name, only when the spelling makes it certain; otherwise null and the message keeps "[name]". */
export function firstNameOf(name: string): string | null {
  const comma = name.indexOf(",");
  const rest = comma >= 0 ? name.slice(comma + 1) : name;
  const words = rest
    .trim()
    .split(/\s+/)
    .filter((w) => !TITLES.has(w.toLowerCase().replace(/\./g, "")));
  // Without a comma we cannot tell a first name from a surname unless there are at least two words.
  if (words.length === 0 || (comma < 0 && words.length < 2)) return null;
  const first = words[0];
  if (!/^\p{L}[\p{L}'-]+$/u.test(first)) return null;
  return first[0].toUpperCase() + first.slice(1).toLowerCase();
}

function companiesHouseLink(
  fact: FactRow | undefined,
  companyNumber: string | null,
): string | null {
  if (fact?.source_url) return fact.source_url;
  return companyNumber
    ? `https://find-and-update.company-information.service.gov.uk/company/${encodeURIComponent(companyNumber)}/officers`
    : null;
}

type Person = { name: string; role?: string; kind?: string };

function people(fact: FactRow | undefined): Person[] {
  if (!fact || fact.status !== "found" || !Array.isArray(fact.value)) return [];
  return (fact.value as unknown[]).flatMap((p) => {
    if (typeof p !== "object" || p === null) return [];
    const o = p as Record<string, unknown>;
    if (typeof o.name !== "string" || !o.name.trim()) return [];
    return [
      {
        name: o.name.trim(),
        role: typeof o.role === "string" ? o.role : undefined,
        kind: typeof o.kind === "string" ? o.kind : undefined,
      },
    ];
  });
}

const MAX_NAMES = 5;

/** In a larger firm one partner rarely decides alone, so the salesperson is told who to look for. */
export const LARGER_FIRM_NOTE =
  "This is a larger firm: ask for the partner who looks after advisory or business services. Other partners may need to agree.";

/** One practice, several companies: the salesperson calls once. No names are needed. */
export function siblingsNote(n: number): string {
  return `This practice has ${n} other ${n === 1 ? "company" : "companies"} at the same address with the same directors: one call covers them.`;
}

/** Who to ask for: only names Companies House shows, each with its link. Never an address or a date of birth. */
export function askFor(
  firm: SheetFirm,
  facts: Map<string, FactRow>,
): Pick<CallSheet, "askFor" | "askForNote"> {
  const base = askForByLegalForm(firm, facts);
  const sized =
    firm.size_label === "larger_firm"
      ? { ...base, askForNote: `${LARGER_FIRM_NOTE} ${base.askForNote}` }
      : base;
  const n = firm.siblings ?? 0;
  return n > 0 ? { ...sized, askForNote: `${sized.askForNote} ${siblingsNote(n)}` } : sized;
}

function askForByLegalForm(
  firm: SheetFirm,
  facts: Map<string, FactRow>,
): Pick<CallSheet, "askFor" | "askForNote"> {
  const officersFact = facts.get(FACT.chOfficers);
  const ownersFact = facts.get(FACT.chOwners);
  const officers = people(officersFact);
  const owners = people(ownersFact).filter((o) => !/corporate|legal|^company$/i.test(o.kind ?? ""));
  const officersUrl = companiesHouseLink(officersFact, firm.company_number);

  if (firm.company_number === null) {
    return {
      askFor: [],
      askForNote: "Not found on Companies House, may be a sole trader. Ask for the owner.",
    };
  }
  if (officers.length === 0 || !officersUrl) {
    return {
      askFor: [],
      askForNote: "No director or partner name is saved for this firm. Ask who owns the firm.",
    };
  }

  if (firm.legal_form === "llp") {
    const members = officers.filter((o) => /member/i.test(o.role ?? ""));
    const list = (members.length > 0 ? members : officers).slice(0, MAX_NAMES);
    return {
      askFor: list.map((o) => ({
        name: o.name,
        role: "Partner (member of the LLP)",
        sourceUrl: officersUrl,
      })),
      askForNote: 'Ask for a partner. Companies House calls the partners of an LLP "members".',
    };
  }

  const directors = officers.filter((o) => /director/i.test(o.role ?? ""));
  const pool = directors.length > 0 ? directors : officers;
  const owning = pool.filter((d) => owners.some((o) => samePerson(o.name, d.name)));
  if (owning.length > 0) {
    return {
      askFor: owning
        .slice(0, MAX_NAMES)
        .map((d) => ({ name: d.name, role: "Director and owner", sourceUrl: officersUrl })),
      askForNote:
        pool.length === 1
          ? "Ask for the owner. Companies House shows one active director, who also owns the firm."
          : "Ask for a director who also owns the firm.",
    };
  }
  return {
    askFor: pool
      .slice(0, MAX_NAMES)
      .map((d) => ({ name: d.name, role: "Director", sourceUrl: officersUrl })),
    askForNote:
      "Companies House lists these directors. It does not show us which of them owns the firm, so ask for the owner.",
  };
}

export function sectorsOnWebsite(facts: Map<string, FactRow>): SectorId[] {
  const fact = facts.get(FACT.webSectors);
  if (!fact || fact.status !== "found" || !Array.isArray(fact.value)) return [];
  const named = (fact.value as unknown[]).map((x) =>
    typeof x === "object" && x !== null ? (x as { sector?: unknown }).sector : x,
  );
  return SECTORS.filter((s) => named.includes(s));
}

function listWords(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function sectorWords(sectors: SectorId[]): string {
  return listWords(sectors.map((s) => SECTOR_LABEL[s].toLowerCase()));
}

/** How a sector reads after "the businesses registered at your office address ...". */
const SECTOR_PHRASE: Record<SectorId, string> = {
  construction: "are in construction",
  hospitality: "are in hospitality",
  retail: "are in retail",
  manufacturing: "are in manufacturing",
  workshops_garages: "are workshops and garages",
  healthcare: "are in healthcare",
  professional_services: "are in professional services",
  transport_logistics: "are in transport and logistics",
  recruitment: "are recruitment agencies",
};

/** A short mark for lists and the firm page. */
export const FINANCE_TAG = "Says it helps clients raise finance";

/** True when the firm's own website says it helps clients raise, arrange or find finance. */
export function helpsRaiseFinance(facts: Map<string, FactRow>): boolean {
  const f = facts.get(FACT.webFinanceOffer);
  return f !== undefined && f.status === "found" && f.value === true;
}

/** "Many" has to be true: at least this many companies in the sector, and at least this share of all at the address. */
export const LEADING_SECTOR = { minCompanies: 5, minShare: 0.2 };

/**
 * The sector most of the companies registered at the firm's address are in, when that is safe to say aloud.
 * Null without an estimate, at a shared or virtual office, or when no sector stands out.
 */
export function leadingSector(facts: Map<string, FactRow>): SectorId | null {
  const value = (key: string) => {
    const f = facts.get(key);
    return f && f.status === "found" ? f.value : undefined;
  };
  if ((value(FACT.sharedOffice) as { shared?: unknown } | undefined)?.shared === true) return null;
  const bySector = (value(FACT.estClientsInSectors) as { bySector?: unknown } | undefined)
    ?.bySector;
  const all = value(FACT.estClients);
  if (typeof bySector !== "object" || bySector === null || typeof all !== "number" || all <= 0)
    return null;
  let best: SectorId | null = null;
  let bestCount = 0;
  for (const s of SECTORS) {
    const n = (bySector as Record<string, unknown>)[s];
    if (typeof n === "number" && n > bestCount) [best, bestCount] = [s, n];
  }
  return best !== null &&
    bestCount >= LEADING_SECTOR.minCompanies &&
    bestCount / all >= LEADING_SECTOR.minShare
    ? best
    : null;
}

/**
 * The true reason for the call, to be said right after "I'm calling because". Built from saved facts only.
 * No number is spoken as a fact, and companies at the address are never called the firm's clients.
 */
export function openingReason(
  sectors: SectorId[],
  leading: SectorId | null = null,
  helpsRaiseFinance = false,
): string {
  // Worded loosely on purpose: it must be true for every such website, whatever product it names.
  if (helpsRaiseFinance)
    return "your website says you help clients raise finance, and that is exactly what we do day to day";
  if (sectors.length > 0) {
    return `your website says you work with ${sectorWords(sectors)} businesses, and we help small businesses like those find finance`;
  }
  if (leading) {
    return `many of the businesses registered at your office address ${SECTOR_PHRASE[leading]}, and those are the kind of businesses we help find finance`;
  }
  return "you look after local small businesses, and I'd like to show you how we could help them find finance";
}

const BUSY_MONTH = 0; // January: tax returns are due at the end of it.

function monthName(monthIndex: number): string {
  return new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2001, monthIndex % 12, 15)),
  );
}

/** In the busy month we only ask for 15 minutes in the month after it. The month is worked out from today's date. */
export function timingAsk(now: Date): string {
  const month =
    Number(
      new Intl.DateTimeFormat("en-GB", { month: "numeric", timeZone: "Europe/London" }).format(now),
    ) - 1;
  if (month === BUSY_MONTH) {
    return `I know ${monthName(month)} is busy. Could we speak for 15 minutes in ${monthName(month + 1)}?`;
  }
  return "Could we book 15 minutes this week, so I can show you how it would work for your clients?";
}

/** A short first message to edit and send by hand. Trust and the own-brand page first, commission second. */
export function firstMessage(input: {
  askForNames: string[];
  sectors: SectorId[];
  now: Date;
  leading?: SectorId | null;
  helpsRaiseFinance?: boolean;
}): string {
  const first = input.askForNames.length === 1 ? firstNameOf(input.askForNames[0]) : null;
  const lines = [
    `Hi ${first ?? "[name]"},`,
    "",
    "I'm [your name] from Capzy. We help small businesses find finance.",
    "",
    "Your clients trust you. With us they see a page in your own brand, and we do the work behind it.",
  ];
  if (input.helpsRaiseFinance) {
    lines.push(
      "",
      "I saw on your website that you help clients raise finance. That is exactly what we do day to day.",
    );
  } else if (input.sectors.length > 0) {
    lines.push(
      "",
      `I saw on your website that you work with ${sectorWords(input.sectors)} businesses.`,
    );
  } else if (input.leading) {
    lines.push(
      "",
      `Many of the businesses registered at your office address ${SECTOR_PHRASE[input.leading]}. Those are the kind of businesses we help find finance.`,
    );
  }
  lines.push(
    "",
    "It's free to join, and you earn a share of our commission when a client gets funded.",
    "",
    timingAsk(input.now),
    "",
    "[your name]",
  );
  return lines.join("\n");
}

/** The question of step 5, taken from the script version in use. */
export function goodQuestion(script: ScriptContent): string {
  const step =
    script.steps.find((s) => s.id === "question") ??
    SCRIPT_V1.steps.find((s) => s.id === "question")!;
  const quoted = step.text.match(/"([^"]+)"/);
  return quoted ? quoted[1] : step.text;
}

export function professionalBody(facts: Map<string, FactRow>): CallSheet["professionalBody"] {
  const fact = facts.get(FACT.webBody);
  if (!fact || fact.status !== "found" || typeof fact.value !== "string" || !fact.value.trim()) {
    return { name: null, note: BODY_NOT_FOUND_NOTE };
  }
  const name = fact.value.trim();
  return {
    name,
    note: name.toUpperCase() === "ACCA" ? ACCA_NOTE : OTHER_BODY_NOTE,
    sourceUrl: fact.source_url ?? undefined,
  };
}

/**
 * What public sources did not tell us, as questions to ask on the call.
 * Only a missing fact makes a question; nothing here states anything about the firm.
 */
export function askOnCall(
  firm: SheetFirm,
  facts: Map<string, FactRow>,
  script: ScriptContent,
): CallSheet["askOnCall"] {
  const foundFact = (key: string) => {
    const f = facts.get(key);
    return f && f.status === "found" ? f : undefined;
  };
  const ask: CallSheet["askOnCall"] = [];
  if (foundFact(FACT.webIsPractice)?.value !== true) {
    ask.push({
      topic: "is_practice",
      question: "Do you prepare accounts or tax returns for business clients?",
    });
  }
  if (sectorsOnWebsite(facts).length === 0) {
    ask.push({ topic: "sectors", question: "What kinds of businesses are most of your clients?" });
  }
  if (
    firm.size_label === undefined ||
    firm.size_label === null ||
    firm.size_label === "not_confirmed"
  ) {
    ask.push({ topic: "team_size", question: "How many people are in the practice?" });
  }
  if (!foundFact(FACT.webFinanceOffer)) {
    const at = script.steps.findIndex((s) => s.id === "question");
    const where =
      at >= 0
        ? `step ${at + 1} of the script ("${script.steps[at].title}")`
        : "the script's question about what they do today";
    ask.push({
      topic: "finance_offer",
      question: `No extra question needed: ${where} already asks what they do when a client needs money. Listen for whether the firm arranges finance itself.`,
    });
  }
  if (professionalBody(facts).name === null) {
    ask.push({
      topic: "professional_body",
      question: "Which professional body are you a member of?",
    });
  }
  return ask;
}

/** One step of the script, ready to show for one firm. */
export type SheetStep = {
  id: string;
  title: string;
  /** 1, 2, 3... for the steps of the call in order; null for a side branch. */
  number: number | null;
  /** True for a step that is shown beside the numbered steps (someone else answers), not in their sequence. */
  branch: boolean;
  /** When the step applies, if it is conditional. */
  when: string | null;
  /** The words to say, one entry per line, without quotes. Placeholders such as [name] are left for the screen to fill. */
  say: string[];
  /** What to do in the tool, if anything. */
  instruction: string | null;
};
export type SheetScript = { version: number | null; steps: SheetStep[] };
export type CallSheetWithScript = CallSheet & {
  script: SheetScript;
  /** Short marks to show next to the firm, e.g. "Says it helps clients raise finance". Empty when there is none. */
  tags: string[];
};

const FIND_OUT_ORDER = ["is_practice", "sectors", "team_size", "professional_body"] as const;

/** The spoken lines of a stored step. Older stored versions have only `text`: the quoted parts are the words to say. */
function spokenLines(step: { text: string; say?: unknown }): {
  say: string[];
  rest: string | null;
} {
  if (Array.isArray(step.say) && step.say.every((l) => typeof l === "string"))
    return { say: step.say as string[], rest: null };
  const say = [...step.text.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const rest = step.text
    .replace(/"[^"]+"/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { say, rest: rest || null };
}

/**
 * The script put together for one firm, as one list:
 * the line for a receptionist first (a side branch), then the numbered steps, with a "Find out" step
 * right after the open question when public sources left something unknown about this firm.
 */
export function assembleScript(
  script: ScriptContent,
  input: { askForNames: string[]; askOnCall: CallSheet["askOnCall"]; version?: number },
): SheetScript {
  const stored = script as ScriptContent & { gatekeeper?: Record<string, unknown> };
  const steps: SheetStep[] = [];

  const gate = stored.gatekeeper ?? (SCRIPT_V1.gatekeeper as unknown as Record<string, unknown>);
  const named = input.askForNames.length > 0;
  const text = (v: unknown, fallback: string) => (typeof v === "string" && v.trim() ? v : fallback);
  const lines = (v: unknown, fallback: string[]) =>
    Array.isArray(v) && v.every((l) => typeof l === "string") && v.length > 0
      ? (v as string[])
      : fallback;
  steps.push({
    id: "gatekeeper",
    title: text(gate.title, SCRIPT_V1.gatekeeper.title),
    number: null,
    branch: true,
    when: text(gate.when, SCRIPT_V1.gatekeeper.when!),
    say: named
      ? lines(gate.say, SCRIPT_V1.gatekeeper.say)
      : lines(gate.sayWithoutName, SCRIPT_V1.gatekeeper.sayWithoutName),
    instruction: named
      ? text(gate.instruction, SCRIPT_V1.gatekeeper.instruction!)
      : text(gate.instructionWithoutName, SCRIPT_V1.gatekeeper.instructionWithoutName),
  });

  const findOut = FIND_OUT_ORDER.flatMap((topic) =>
    input.askOnCall.filter((a) => a.topic === topic).map((a) => a.question),
  );
  let number = 0;
  for (const s of script.steps as (ScriptContent["steps"][number] & {
    say?: unknown;
    instruction?: unknown;
    when?: unknown;
  })[]) {
    const spoken = spokenLines(s);
    steps.push({
      id: s.id,
      title: s.title,
      number: ++number,
      branch: false,
      when: typeof s.when === "string" ? s.when : null,
      say: spoken.say,
      instruction: typeof s.instruction === "string" ? s.instruction : spoken.rest,
    });
    if (s.id === "question" && findOut.length > 0) {
      steps.push({
        id: "find_out",
        title: "Find out",
        number: ++number,
        branch: false,
        when: null,
        say: findOut,
        instruction: null,
      });
    }
  }
  return { version: input.version ?? null, steps };
}

/** The whole call sheet from saved rows. Pure: same rows and same date give the same sheet. */
export function buildCallSheet(
  firm: SheetFirm,
  facts: Map<string, FactRow>,
  script: ScriptContent,
  now: Date,
  scriptVersion?: number,
): CallSheetWithScript {
  const who = askFor(firm, facts);
  const sectors = sectorsOnWebsite(facts);
  const questions = askOnCall(firm, facts, script);
  const leading = leadingSector(facts);
  const finance = helpsRaiseFinance(facts);
  return {
    firmId: firm.id,
    ...who,
    openingReason: openingReason(sectors, leading, finance),
    firstMessage: firstMessage({
      askForNames: who.askFor.map((a) => a.name),
      sectors,
      now,
      leading,
      helpsRaiseFinance: finance,
    }),
    goodQuestion: goodQuestion(script),
    professionalBody: professionalBody(facts),
    sectorsOnWebsite: sectors,
    askOnCall: questions,
    tags: finance ? [FINANCE_TAG] : [],
    script: assembleScript(script, {
      askForNames: who.askFor.map((a) => a.name),
      askOnCall: questions,
      version: scriptVersion,
    }),
  };
}
