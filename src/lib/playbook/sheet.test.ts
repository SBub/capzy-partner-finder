import { describe, expect, it } from "vitest";
import type { ScriptContent } from "../contracts";
import { FACT, type FactRow, type SectorId } from "../facts";
import { ACCA_NOTE, BODY_NOT_FOUND_NOTE, OTHER_BODY_NOTE, SCRIPT_V1 } from "./script-v1";
import {
  FINANCE_TAG,
  LARGER_FIRM_NOTE,
  LEADING_SECTOR,
  askFor,
  askOnCall,
  assembleScript,
  buildCallSheet,
  firstMessage,
  firstNameOf,
  goodQuestion,
  helpsRaiseFinance,
  leadingSector,
  openingReason,
  professionalBody,
  samePerson,
  sectorsOnWebsite,
  siblingsNote,
  timingAsk,
  type SheetFirm,
} from "./sheet";

const OFFICERS_URL = "https://example.test/company/TEST0001/officers";
const fact = (key: string, value: unknown, over: Partial<FactRow> = {}): [string, FactRow] => [
  key,
  {
    id: `fact-${key}`,
    firm_id: "firm-1",
    key: key as FactRow["key"],
    status: "found",
    value,
    is_estimate: false,
    source: "companies_house",
    source_url: OFFICERS_URL,
    quote: null,
    page_snapshot_id: null,
    fetched_at: "2026-03-01T09:00:00Z",
    superseded_at: null,
    removed_at: null,
    removed_reason: null,
    ...over,
  },
];
const facts = (...rows: [string, FactRow][]) => new Map(rows);
const firm = (over: Partial<SheetFirm> = {}): SheetFirm => ({
  id: "firm-1",
  name: "TEST Made-up Accountants",
  company_number: "TEST0001",
  legal_form: "ltd",
  size_label: "solo",
  ...over,
});
const officers = (...people: { name: string; role?: string }[]) => fact(FACT.chOfficers, people);
const owners = (...people: { name: string; kind?: string }[]) => fact(FACT.chOwners, people);
const MARCH = new Date("2026-03-10T12:00:00Z");

describe("two spellings of one person", () => {
  it("match across the register's order, titles and middle names", () => {
    expect(samePerson("PLACEHOLDER, Ada Mary", "Mrs Ada Placeholder")).toBe(true);
    expect(samePerson("Dr. Ada Placeholder", "ada placeholder")).toBe(true);
  });

  it("do not match on one shared name, or on a single word", () => {
    expect(samePerson("PLACEHOLDER, Ada", "PLACEHOLDER, Bea")).toBe(false);
    expect(samePerson("Placeholder", "Placeholder")).toBe(false);
    expect(samePerson("Mr Placeholder", "Ada Placeholder")).toBe(false);
  });
});

describe("the first name for the greeting", () => {
  it("is taken when the spelling makes it certain", () => {
    expect(firstNameOf("PLACEHOLDER, ada mary")).toBe("Ada");
    expect(firstNameOf("Ms ADA Placeholder")).toBe("Ada");
    expect(firstNameOf("PLACEHOLDER, Dr. Ada")).toBe("Ada");
  });

  it("is left open when it is not certain", () => {
    expect(firstNameOf("Placeholder")).toBeNull();
    expect(firstNameOf("Mr Placeholder")).toBeNull();
    expect(firstNameOf("PLACEHOLDER, A.")).toBeNull();
    expect(firstNameOf("PLACEHOLDER,")).toBeNull();
    expect(firstNameOf("")).toBeNull();
  });
});

describe("who to ask for", () => {
  it("is the owner to ask about when the firm is not on Companies House", () => {
    expect(
      askFor(
        firm({ company_number: null }),
        facts(officers({ name: "PLACEHOLDER, Ada", role: "director" })),
      ),
    ).toEqual({
      askFor: [],
      askForNote: "Not found on Companies House, may be a sole trader. Ask for the owner.",
    });
  });

  it("is nobody by name when no director is saved, or the saved fact says none was found", () => {
    const note = "No director or partner name is saved for this firm. Ask who owns the firm.";
    expect(askFor(firm(), facts())).toEqual({ askFor: [], askForNote: note });
    expect(
      askFor(
        firm(),
        facts(
          fact(FACT.chOfficers, [{ name: "PLACEHOLDER, Ada", role: "director" }], {
            status: "not_found",
          }),
        ),
      ),
    ).toEqual({ askFor: [], askForNote: note });
    expect(
      askFor(
        firm(),
        facts(officers({ name: "  " }, { role: "director" } as unknown as { name: string })),
      ),
    ).toEqual({ askFor: [], askForNote: note });
  });

  it("is the one director who also owns the firm, with the link the name came from", () => {
    const result = askFor(
      firm(),
      facts(
        officers({ name: "PLACEHOLDER, Ada", role: "director" }),
        owners({ name: "Mrs Ada Placeholder", kind: "individual" }),
      ),
    );
    expect(result.askFor).toEqual([
      { name: "PLACEHOLDER, Ada", role: "Director and owner", sourceUrl: OFFICERS_URL },
    ]);
    expect(result.askForNote).toBe(
      "Ask for the owner. Companies House shows one active director, who also owns the firm.",
    );
  });

  it("is the directors who own, not the ones who do not, and never the secretary", () => {
    const result = askFor(
      firm(),
      facts(
        officers(
          { name: "PLACEHOLDER, Ada", role: "director" },
          { name: "SAMPLE, Bea", role: "director" },
          { name: "MADEUP, Cy", role: "secretary" },
        ),
        owners(
          { name: "Bea Sample", kind: "individual" },
          { name: "Cy Madeup", kind: "individual" },
        ),
      ),
    );
    expect(result.askFor.map((a) => a.name)).toEqual(["SAMPLE, Bea"]);
    expect(result.askForNote).toBe("Ask for a director who also owns the firm.");
  });

  it("is every director when the register does not show who owns: a company as owner is not a person to ask for", () => {
    const result = askFor(
      firm(),
      facts(
        officers(
          { name: "PLACEHOLDER, Ada", role: "director" },
          { name: "SAMPLE, Bea", role: "director" },
        ),
        owners({ name: "PLACEHOLDER, Ada", kind: "corporate-entity" }),
      ),
    );
    expect(result.askFor.map((a) => [a.name, a.role])).toEqual([
      ["PLACEHOLDER, Ada", "Director"],
      ["SAMPLE, Bea", "Director"],
    ]);
    expect(result.askForNote).toContain("does not show us which of them owns the firm");
  });

  it("is the members of an LLP, called partners", () => {
    const result = askFor(
      firm({ legal_form: "llp" }),
      facts(
        officers(
          { name: "PLACEHOLDER, Ada", role: "llp-designated-member" },
          { name: "SAMPLE, Bea", role: "secretary" },
        ),
      ),
    );
    expect(result.askFor).toEqual([
      { name: "PLACEHOLDER, Ada", role: "Partner (member of the LLP)", sourceUrl: OFFICERS_URL },
    ]);
    expect(result.askForNote).toContain('"members"');
  });

  it("is at most five names", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      name: `MADEUP${"ABCDEFGH"[i]}, Person`,
      role: "director",
    }));
    expect(askFor(firm(), facts(officers(...many))).askFor).toHaveLength(5);
  });

  it("links to the firm's Companies House page when the saved fact has no link, and never holds more than name, role and link", () => {
    const result = askFor(
      firm(),
      facts(
        fact(
          FACT.chOfficers,
          [
            {
              name: "PLACEHOLDER, Ada",
              role: "director",
              date_of_birth: "1970-01",
              address: "TEST address",
            },
          ],
          { source_url: null },
        ),
      ),
    );
    expect(result.askFor).toEqual([
      {
        name: "PLACEHOLDER, Ada",
        role: "Director",
        sourceUrl:
          "https://find-and-update.company-information.service.gov.uk/company/TEST0001/officers",
      },
    ]);
  });

  it("starts with the note for a larger firm, and ends with the note for several companies of one practice", () => {
    const one = facts(officers({ name: "PLACEHOLDER, Ada", role: "director" }));
    const plain = askFor(firm(), one).askForNote;
    expect(askFor(firm({ size_label: "larger_firm" }), one).askForNote).toBe(
      `${LARGER_FIRM_NOTE} ${plain}`,
    );
    expect(askFor(firm({ siblings: 2 }), one).askForNote).toBe(`${plain} ${siblingsNote(2)}`);
    expect(askFor(firm({ siblings: 0 }), one).askForNote).toBe(plain);
    expect(siblingsNote(1)).toContain("1 other company at");
    expect(siblingsNote(3)).toContain("3 other companies at");
  });
});

describe("the sectors a firm's website names", () => {
  it("are read from the saved fact, in the fixed order, unknown ones left out", () => {
    const row = fact(FACT.webSectors, [
      { sector: "retail", quote: "TEST" },
      "construction",
      { sector: "made_up_sector" },
      null,
      7,
    ]);
    expect(sectorsOnWebsite(facts(row))).toEqual(["construction", "retail"]);
  });

  it("are none without the fact, or when the fact says nothing was found", () => {
    expect(sectorsOnWebsite(facts())).toEqual([]);
    expect(
      sectorsOnWebsite(
        facts(fact(FACT.webSectors, [{ sector: "retail" }], { status: "not_found" })),
      ),
    ).toEqual([]);
    expect(sectorsOnWebsite(facts(fact(FACT.webSectors, "retail")))).toEqual([]);
  });
});

describe("the sector most companies at the address are in", () => {
  const estimate = (all: unknown, bySector: Record<string, unknown>, shared = false) =>
    facts(
      fact(FACT.estClients, all),
      fact(FACT.estClientsInSectors, { total: 0, bySector }),
      fact(FACT.sharedOffice, { shared }),
    );

  it("is named when it has enough companies and a large enough share", () => {
    expect(leadingSector(estimate(20, { retail: 5, construction: 4 }))).toBe("retail");
  });

  it("is not named below the minimum count or the minimum share", () => {
    expect(leadingSector(estimate(20, { retail: LEADING_SECTOR.minCompanies - 1 }))).toBeNull();
    expect(leadingSector(estimate(26, { retail: 5 }))).toBeNull();
    expect(leadingSector(estimate(25, { retail: 5 }))).toBe("retail");
  });

  it("is never named at a shared or virtual office, or without an estimate", () => {
    expect(leadingSector(estimate(20, { retail: 10 }, true))).toBeNull();
    expect(
      leadingSector(facts(fact(FACT.estClientsInSectors, { bySector: { retail: 10 } }))),
    ).toBeNull();
    expect(leadingSector(estimate(0, { retail: 10 }))).toBeNull();
    expect(leadingSector(estimate("20", { retail: 10 }))).toBeNull();
    expect(
      leadingSector(
        facts(
          fact(FACT.estClients, 20, { status: "not_found" }),
          fact(FACT.estClientsInSectors, { bySector: { retail: 10 } }),
        ),
      ),
    ).toBeNull();
  });

  it("is the first of the fixed order on a tie, and ignores a sector it does not know", () => {
    expect(leadingSector(estimate(20, { retail: 6, construction: 6, made_up_sector: 19 }))).toBe(
      "construction",
    );
  });
});

describe("the true reason for the call", () => {
  it("is the finance offer first, when the website states one", () => {
    expect(openingReason(["retail"], "construction", true)).toBe(
      "your website says you help clients raise finance, and that is exactly what we do day to day",
    );
  });

  it("is the sectors the website names, joined as a person would say them", () => {
    expect(openingReason(["retail"])).toContain("you work with retail businesses");
    expect(openingReason(["construction", "retail"])).toContain(
      "you work with construction and retail businesses",
    );
    expect(openingReason(["construction", "retail", "workshops_garages"], "healthcare")).toContain(
      "construction, retail and workshops and garages businesses",
    );
  });

  it("is the companies at the address when the website names no sector, never called clients and never with a number", () => {
    const reason = openingReason([], "recruitment");
    expect(reason).toBe(
      "many of the businesses registered at your office address are recruitment agencies, and those are the kind of businesses we help find finance",
    );
    expect(reason).not.toMatch(/\d|client/);
  });

  it("says nothing about the firm when nothing is known", () => {
    expect(openingReason([])).toBe(
      "you look after local small businesses, and I'd like to show you how we could help them find finance",
    );
  });
});

describe("the ask for time", () => {
  it("is for 15 minutes in February during January, the busy month", () => {
    expect(timingAsk(new Date("2026-01-15T12:00:00Z"))).toBe(
      "I know January is busy. Could we speak for 15 minutes in February?",
    );
  });

  it("is for 15 minutes this week in every other month", () => {
    for (const day of ["2026-02-01T12:00:00Z", "2026-07-15T12:00:00Z", "2026-12-31T12:00:00Z"]) {
      expect(timingAsk(new Date(day))).toBe(
        "Could we book 15 minutes this week, so I can show you how it would work for your clients?",
      );
    }
  });

  it("goes by the date in the United Kingdom at the turn of the month", () => {
    expect(timingAsk(new Date("2026-01-31T23:30:00Z"))).toContain("January is busy");
    expect(timingAsk(new Date("2026-02-01T00:30:00Z"))).not.toContain("January");
    expect(timingAsk(new Date("2025-12-31T23:59:00Z"))).not.toContain("January");
  });
});

describe("the first message to edit and send by hand", () => {
  const base = { sectors: [] as SectorId[], now: MARCH };

  it("greets by first name only when exactly one certain name is known", () => {
    expect(firstMessage({ ...base, askForNames: ["PLACEHOLDER, Ada"] }).split("\n")[0]).toBe(
      "Hi Ada,",
    );
    expect(
      firstMessage({ ...base, askForNames: ["PLACEHOLDER, Ada", "SAMPLE, Bea"] }).split("\n")[0],
    ).toBe("Hi [name],");
    expect(firstMessage({ ...base, askForNames: ["Placeholder"] }).split("\n")[0]).toBe(
      "Hi [name],",
    );
    expect(firstMessage({ ...base, askForNames: [] }).split("\n")[0]).toBe("Hi [name],");
  });

  it("leads with trust, puts the commission after it, and ends with the ask for time and the sender's gap", () => {
    const message = firstMessage({ ...base, askForNames: [] });
    expect(message.indexOf("Your clients trust you.")).toBeGreaterThan(0);
    expect(message.indexOf("Your clients trust you.")).toBeLessThan(
      message.indexOf("share of our commission"),
    );
    expect(message.split("\n").slice(-3)).toEqual([timingAsk(MARCH), "", "[your name]"]);
  });

  it("adds one sentence about the firm, by the same order of reasons as the call, or none", () => {
    const nothing = firstMessage({ ...base, askForNames: [] });
    expect(nothing).not.toContain("website");
    expect(nothing).not.toContain("office address");
    expect(
      firstMessage({
        ...base,
        askForNames: [],
        sectors: ["retail"],
        leading: "construction",
        helpsRaiseFinance: true,
      }),
    ).toContain("I saw on your website that you help clients raise finance.");
    const bySector = firstMessage({
      ...base,
      askForNames: [],
      sectors: ["retail"],
      leading: "construction",
    });
    expect(bySector).toContain("I saw on your website that you work with retail businesses.");
    expect(bySector).not.toContain("office address");
    expect(firstMessage({ ...base, askForNames: [], leading: "construction" })).toContain(
      "Many of the businesses registered at your office address are in construction.",
    );
  });
});

describe("the open question of the script", () => {
  it("is the quoted words of the question step of the version in use", () => {
    const own = {
      ...SCRIPT_V1,
      steps: [{ id: "question", title: "Q", text: '"TEST what do you do today?" Listen.' }],
    } as ScriptContent;
    expect(goodQuestion(own)).toBe("TEST what do you do today?");
    expect(
      goodQuestion({
        ...own,
        steps: [{ id: "question", title: "Q", text: "TEST unquoted question" }],
      }),
    ).toBe("TEST unquoted question");
  });

  it("is the starting script's question when the version has no such step", () => {
    expect(goodQuestion({ ...SCRIPT_V1, steps: [] })).toBe(
      SCRIPT_V1.steps.find((s) => s.id === "question")!.say[0],
    );
  });
});

describe("the professional body note", () => {
  it("gives the note on commission for ACCA, however the name is written", () => {
    expect(
      professionalBody(
        facts(fact(FACT.webBody, " acca ", { source_url: "https://example.test/about" })),
      ),
    ).toEqual({ name: "acca", note: ACCA_NOTE, sourceUrl: "https://example.test/about" });
  });

  it("says to ask for any other body, and when none was found", () => {
    expect(professionalBody(facts(fact(FACT.webBody, "ICAEW"))).note).toBe(OTHER_BODY_NOTE);
    expect(professionalBody(facts())).toEqual({ name: null, note: BODY_NOT_FOUND_NOTE });
    expect(professionalBody(facts(fact(FACT.webBody, "ACCA", { status: "not_found" })))).toEqual({
      name: null,
      note: BODY_NOT_FOUND_NOTE,
    });
    expect(professionalBody(facts(fact(FACT.webBody, "  ")))).toEqual({
      name: null,
      note: BODY_NOT_FOUND_NOTE,
    });
  });
});

describe("what to find out on the call", () => {
  const everything = facts(
    fact(FACT.webIsPractice, true),
    fact(FACT.webSectors, [{ sector: "retail" }]),
    fact(FACT.webFinanceOffer, false),
    fact(FACT.webBody, "ICAEW"),
  );
  const topics = (f: SheetFirm, known: Map<string, FactRow>) =>
    askOnCall(f, known, SCRIPT_V1).map((a) => a.topic);

  it("is nothing when public sources told us everything", () => {
    expect(askOnCall(firm(), everything, SCRIPT_V1)).toEqual([]);
  });

  it("is one question per missing fact when nothing is known", () => {
    expect(topics(firm({ size_label: "not_confirmed" }), facts())).toEqual([
      "is_practice",
      "sectors",
      "team_size",
      "finance_offer",
      "professional_body",
    ]);
    expect(topics(firm({ size_label: null }), everything)).toEqual(["team_size"]);
  });

  it("asks whether it is a practice when the website did not say yes", () => {
    const unsure = new Map(everything);
    unsure.set(...fact(FACT.webIsPractice, false));
    expect(topics(firm(), unsure)).toEqual(["is_practice"]);
  });

  it("does not ask about finance again when the website answered it, yes or no", () => {
    const withoutFinance = new Map(everything);
    withoutFinance.delete(FACT.webFinanceOffer);
    const [item] = askOnCall(firm(), withoutFinance, SCRIPT_V1);
    expect(item.topic).toBe("finance_offer");
    const at = SCRIPT_V1.steps.findIndex((s) => s.id === "question");
    expect(item.question).toContain(`step ${at + 1} of the script ("Question")`);
    expect(askOnCall(firm(), withoutFinance, { ...SCRIPT_V1, steps: [] })[0].question).toContain(
      "the script's question about what they do today",
    );
  });
});

describe("the script put together for one firm", () => {
  const assembled = (
    names: string[],
    questions: Parameters<typeof assembleScript>[1]["askOnCall"] = [],
  ) => assembleScript(SCRIPT_V1, { askForNames: names, askOnCall: questions, version: 3 });

  it("starts with the line for a receptionist as a side branch, then numbers the steps of the call", () => {
    const script = assembled(["PLACEHOLDER, Ada"]);
    expect(script.version).toBe(3);
    expect(script.steps[0]).toMatchObject({
      id: "gatekeeper",
      number: null,
      branch: true,
      say: SCRIPT_V1.gatekeeper.say,
      instruction: SCRIPT_V1.gatekeeper.instruction,
    });
    expect(script.steps.slice(1).map((s) => [s.id, s.number, s.branch])).toEqual(
      SCRIPT_V1.steps.map((s, i) => [s.id, i + 1, false]),
    );
  });

  it("asks the receptionist for the person in charge when no name is known", () => {
    const [gate] = assembled([]).steps;
    expect(gate.say).toEqual(SCRIPT_V1.gatekeeper.sayWithoutName);
    expect(gate.instruction).toBe(SCRIPT_V1.gatekeeper.instructionWithoutName);
  });

  it("puts a Find out step right after the open question, in a fixed order, and renumbers what follows", () => {
    const script = assembled(
      [],
      [
        { topic: "professional_body", question: "TEST which body?" },
        { topic: "finance_offer", question: "TEST note, not a question to ask" },
        { topic: "is_practice", question: "TEST a practice?" },
      ],
    );
    const at = script.steps.findIndex((s) => s.id === "question");
    expect(script.steps[at + 1]).toEqual({
      id: "find_out",
      title: "Find out",
      number: script.steps[at].number! + 1,
      branch: false,
      when: null,
      say: ["TEST a practice?", "TEST which body?"],
      instruction: null,
    });
    expect(script.steps[at + 2].number).toBe(script.steps[at].number! + 2);
    expect(assembled([]).steps.some((s) => s.id === "find_out")).toBe(false);
    expect(
      assembled([], [{ topic: "finance_offer", question: "TEST note" }]).steps.some(
        (s) => s.id === "find_out",
      ),
    ).toBe(false);
  });

  it("keeps the words to say apart from the instruction and the condition", () => {
    const step = assembled([]).steps.find((s) => s.id === "not_interested")!;
    const stored = SCRIPT_V1.steps.find((s) => s.id === "not_interested")!;
    expect(step).toMatchObject({
      say: stored.say,
      instruction: stored.instruction,
      when: stored.when,
    });
    expect(assembled([]).steps.find((s) => s.id === "trust")).toMatchObject({
      instruction: null,
      when: null,
    });
  });

  it("reads an older stored version that has only text: the quoted parts are the words, the rest the instruction", () => {
    const old = {
      steps: [
        { id: "offer", title: "Offer", text: '"TEST first." Then pause. "TEST second."' },
        { id: "trust", title: "Trust", text: '"TEST only words."' },
      ],
      doubts: [],
      whenIfSomeoneElseAnswers: "",
    } as ScriptContent;
    const script = assembleScript(old, { askForNames: [], askOnCall: [] });
    expect(script.version).toBeNull();
    expect(script.steps[1]).toMatchObject({
      say: ["TEST first.", "TEST second."],
      instruction: "Then pause.",
    });
    expect(script.steps[2]).toMatchObject({ say: ["TEST only words."], instruction: null });
    // A version stored before the receptionist's line moved gets today's line.
    expect(script.steps[0].title).toBe(SCRIPT_V1.gatekeeper.title);
  });

  it("uses the receptionist's line of the stored version when it has a usable one", () => {
    const own = {
      ...SCRIPT_V1,
      gatekeeper: {
        ...SCRIPT_V1.gatekeeper,
        title: "TEST title",
        say: ["TEST ask for [name]."],
        sayWithoutName: [],
      },
    } as unknown as ScriptContent;
    expect(
      assembleScript(own, { askForNames: ["PLACEHOLDER, Ada"], askOnCall: [] }).steps[0],
    ).toMatchObject({ title: "TEST title", say: ["TEST ask for [name]."] });
    expect(assembleScript(own, { askForNames: [], askOnCall: [] }).steps[0].say).toEqual(
      SCRIPT_V1.gatekeeper.sayWithoutName,
    );
  });
});

describe("the whole call sheet", () => {
  it("is built from the saved facts only, and is the same for the same facts and date", () => {
    const known = facts(
      officers({ name: "PLACEHOLDER, Ada", role: "director" }),
      owners({ name: "Ada Placeholder", kind: "individual" }),
      fact(FACT.webSectors, [{ sector: "hospitality" }]),
      fact(FACT.webFinanceOffer, true),
      fact(FACT.webIsPractice, true),
      fact(FACT.webBody, "ACCA"),
    );
    const sheet = buildCallSheet(firm(), known, SCRIPT_V1, MARCH, 2);
    expect(sheet).toEqual(buildCallSheet(firm(), known, SCRIPT_V1, MARCH, 2));
    expect(sheet).toMatchObject({
      firmId: "firm-1",
      askFor: [{ name: "PLACEHOLDER, Ada", role: "Director and owner" }],
      sectorsOnWebsite: ["hospitality"],
      tags: [FINANCE_TAG],
      askOnCall: [],
      openingReason: openingReason(["hospitality"], null, true),
      professionalBody: { name: "ACCA", note: ACCA_NOTE },
    });
    expect(sheet.firstMessage.startsWith("Hi Ada,")).toBe(true);
    expect(sheet.script.version).toBe(2);
    expect(sheet.script.steps[0].say).toEqual(SCRIPT_V1.gatekeeper.say);
  });

  it("for a firm we know nothing about: no tag, no name, and every gap becomes a question", () => {
    const sheet = buildCallSheet(firm({ size_label: "not_confirmed" }), facts(), SCRIPT_V1, MARCH);
    expect(sheet.tags).toEqual([]);
    expect(sheet.askFor).toEqual([]);
    expect(sheet.script.steps[0].say).toEqual(SCRIPT_V1.gatekeeper.sayWithoutName);
    expect(sheet.script.steps.find((s) => s.id === "find_out")!.say).toHaveLength(4);
    expect(sheet.firstMessage.startsWith("Hi [name],")).toBe(true);
  });

  it("the finance tag needs the website to say yes: no, unknown and a removed answer give no tag", () => {
    expect(helpsRaiseFinance(facts(fact(FACT.webFinanceOffer, true)))).toBe(true);
    expect(helpsRaiseFinance(facts(fact(FACT.webFinanceOffer, false)))).toBe(false);
    expect(helpsRaiseFinance(facts(fact(FACT.webFinanceOffer, "true")))).toBe(false);
    expect(
      helpsRaiseFinance(facts(fact(FACT.webFinanceOffer, true, { status: "not_found" }))),
    ).toBe(false);
    expect(helpsRaiseFinance(facts())).toBe(false);
  });
});
