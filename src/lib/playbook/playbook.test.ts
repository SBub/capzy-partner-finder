import { afterAll, describe, expect, it } from "vitest";
import { db, must } from "../db";
import type { FactRow } from "../facts";
import { testWorld } from "../pick/test-db";
import { callSheet, currentScript, ensureSeed } from "./index";
import { ACCA_NOTE, BODY_NOT_FOUND_NOTE, OTHER_BODY_NOTE, SCRIPT_V1 } from "./script-v1";
import {
  askFor,
  askOnCall,
  assembleScript,
  buildCallSheet,
  leadingSector,
  openingReason,
  firstMessage,
  firstNameOf,
  goodQuestion,
  professionalBody,
  samePerson,
  timingAsk,
} from "./sheet";

function fact(key: string, value: unknown, o: Partial<FactRow> = {}): FactRow {
  return {
    id: key,
    firm_id: "f",
    key: key as FactRow["key"],
    status: "found",
    value,
    is_estimate: false,
    source: "companies_house",
    source_url: "https://registry.example/company/TEST1/officers",
    quote: null,
    page_snapshot_id: null,
    fetched_at: "2000-01-01T00:00:00Z",
    superseded_at: null,
    removed_at: null,
    removed_reason: null,
    ...o,
  };
}
const facts = (...rows: FactRow[]) => new Map(rows.map((r) => [r.key as string, r]));
const ltd = { id: "f", name: "Made-Up Ledgers Ltd", company_number: "TEST1", legal_form: "ltd" };

describe("script version 1", () => {
  it("has 8 steps with stable ids, the doubts with sources, and the reception line at the start", () => {
    expect(SCRIPT_V1.steps.map((s) => s.id)).toEqual([
      "who_and_why",
      "permission",
      "recording",
      "trust",
      "question",
      "offer",
      "next_step",
      "not_interested",
    ]);
    expect(SCRIPT_V1.steps[3].text).toContain("a page in your own brand");
    expect(SCRIPT_V1.doubts).toHaveLength(10);
    expect(new Set(SCRIPT_V1.doubts.map((d) => d.id)).size).toBe(10);
    expect(SCRIPT_V1.gatekeeper).toMatchObject({
      id: "gatekeeper",
      when: "If a receptionist or assistant answers",
      say: ["Could I speak to [name], please?"],
      sayWithoutName: ["Who looks after services for your business clients?"],
      instruction: "Do not pitch. Ask for the person by name.",
    });
    expect(SCRIPT_V1.whenIfSomeoneElseAnswers).toBe("");
  });
  it("keeps only instructions that change what the salesperson does, and promises nothing the tool lacks", () => {
    const all = JSON.stringify(SCRIPT_V1);
    expect(all).not.toMatch(
      /Then listen|Record it and respect it|what your clients would see|we work under your name/,
    );
    expect(SCRIPT_V1.steps.filter((s) => s.instruction).map((s) => [s.id, s.instruction])).toEqual([
      ["recording", "If no: do not record."],
      ["not_interested", "If yes: mark the firm as do not contact."],
    ]);
    expect(SCRIPT_V1.steps.find((s) => s.id === "next_step")!.say).toEqual([
      "Could we book 15 minutes this week, so I can show you how it would work for your clients?",
    ]);
    // `text` is the same content in the form the screen prints: the words in quotes, then the instruction.
    expect(SCRIPT_V1.steps[2].text).toMatch(
      /^"I'd like to record this call.*" If no: do not record\.$/,
    );
    expect(SCRIPT_V1.steps[4].text).toBe(
      '"When a client needs money for equipment or a tax bill, what do you do today?"',
    );
  });
  it("says so where only Capzy can answer, instead of guessing", () => {
    const needs = SCRIPT_V1.doubts.filter((d) => d.needsCapzy);
    expect(needs.map((d) => d.id)).toEqual(["fca", "percentage"]);
    for (const d of needs) expect(d.answer.startsWith("CAPZY MUST ANSWER")).toBe(true);
    expect(SCRIPT_V1.doubts.find((d) => d.id === "fca")!.answer).toContain("Do not guess");
    expect(JSON.stringify(SCRIPT_V1)).not.toMatch(
      /only Capzy|guaranteed commission|FCA authorised and/i,
    );
  });
  it("gives a source to every answer that states a fact about Capzy", () => {
    for (const d of SCRIPT_V1.doubts.filter((x) => !["percentage", "new_company"].includes(x.id)))
      expect(d.sourceUrl).toMatch(/^https:\/\//);
  });
});

describe("who to ask for", () => {
  it("limited company: a director who is also an owner, with the Companies House link", () => {
    const sheet = askFor(
      ltd,
      facts(
        fact("ch.officers", [
          { name: "PLACEHOLDER, Ada Mary", role: "director" },
          { name: "SAMPLE, Bo", role: "director" },
          { name: "CLERK, Cy", role: "secretary" },
        ]),
        fact("ch.owners", [
          { name: "Mrs Ada Placeholder", kind: "individual-person-with-significant-control" },
        ]),
      ),
    );
    expect(sheet.askFor).toEqual([
      {
        name: "PLACEHOLDER, Ada Mary",
        role: "Director and owner",
        sourceUrl: "https://registry.example/company/TEST1/officers",
      },
    ]);
  });
  it("limited company without a matching owner: the directors, and it says ownership is not shown", () => {
    const sheet = askFor(
      ltd,
      facts(
        fact("ch.officers", [{ name: "SAMPLE, Bo", role: "director" }]),
        fact("ch.owners", [
          {
            name: "Made-Up Holdings Ltd",
            kind: "corporate-entity-person-with-significant-control",
          },
        ]),
      ),
    );
    expect(sheet.askFor).toEqual([
      {
        name: "SAMPLE, Bo",
        role: "Director",
        sourceUrl: "https://registry.example/company/TEST1/officers",
      },
    ]);
    expect(sheet.askForNote).toContain("does not show us which of them owns");
  });
  it("LLP: the members", () => {
    const sheet = askFor(
      { ...ltd, legal_form: "llp" },
      facts(
        fact("ch.officers", [
          { name: "SAMPLE, Bo", role: "llp-designated-member" },
          { name: "PLACEHOLDER, Ada", role: "llp-member" },
        ]),
      ),
    );
    expect(sheet.askFor.map((a) => a.role)).toEqual([
      "Partner (member of the LLP)",
      "Partner (member of the LLP)",
    ]);
  });
  it("unknown: empty with a helpful note, and never 'is a sole trader'", () => {
    const none = askFor({ ...ltd, company_number: null, legal_form: null }, facts());
    expect(none.askFor).toEqual([]);
    expect(none.askForNote).toBe(
      "Not found on Companies House, may be a sole trader. Ask for the owner.",
    );
    expect(askFor(ltd, facts()).askFor).toEqual([]);
    expect(askFor(ltd, facts()).askForNote).toMatch(/Ask who owns the firm/);
  });
  it("matches names written in two ways, and not different people", () => {
    expect(samePerson("PLACEHOLDER, Ada Mary", "Mrs Ada Placeholder")).toBe(true);
    expect(samePerson("PLACEHOLDER, Ada", "Mr Bo Placeholder")).toBe(false);
    expect(samePerson("Placeholder", "Placeholder")).toBe(false);
    expect(firstNameOf("PLACEHOLDER, Ada Mary")).toBe("Ada");
    expect(firstNameOf("Mrs Ada Placeholder")).toBe("Ada");
    expect(firstNameOf("Placeholder")).toBeNull();
  });
});

describe("message, timing and professional body", () => {
  it("asks for February when today is in January, whatever the year", () => {
    expect(timingAsk(new Date("2031-01-10T12:00:00Z"))).toBe(
      "I know January is busy. Could we speak for 15 minutes in February?",
    );
    expect(timingAsk(new Date("2044-01-31T23:30:00Z"))).toContain("in February");
    expect(timingAsk(new Date("2031-03-10T12:00:00Z"))).toBe(
      "Could we book 15 minutes this week, so I can show you how it would work for your clients?",
    );
    // New Year's Eve late evening in London is still December.
    expect(timingAsk(new Date("2031-12-31T23:30:00Z"))).not.toContain("February");
  });
  it("leads with trust and the own-brand page, commission second", () => {
    const msg = firstMessage({
      askForNames: ["PLACEHOLDER, Ada"],
      sectors: ["construction", "retail"],
      now: new Date("2031-01-10T12:00:00Z"),
    });
    expect(msg.startsWith("Hi Ada,")).toBe(true);
    expect(msg.indexOf("your own brand")).toBeGreaterThan(0);
    expect(msg.indexOf("your own brand")).toBeLessThan(msg.indexOf("commission"));
    expect(msg).toContain("you work with construction and retail businesses");
    expect(msg).toContain("15 minutes in February");
    const plain = firstMessage({
      askForNames: [],
      sectors: [],
      now: new Date("2031-06-10T12:00:00Z"),
    });
    expect(plain.startsWith("Hi [name],")).toBe(true);
    expect(plain).not.toContain("your website");
  });
  it("shows the exact ACCA text, 'ask them' for other bodies, and 'not found' otherwise", () => {
    expect(
      professionalBody(
        facts(
          fact("web.professional_body", "ACCA", {
            source: "website",
            source_url: "https://made-up.example/about",
          }),
        ),
      ),
    ).toEqual({
      name: "ACCA",
      note: ACCA_NOTE,
      sourceUrl: "https://made-up.example/about",
    });
    expect(ACCA_NOTE).toBe(
      "ACCA member. They can accept commission if the client agrees in writing. If they ask, say: ACCA suggests putting this in the engagement letter your client signs. Please check with ACCA.",
    );
    expect(professionalBody(facts(fact("web.professional_body", "ICAEW"))).note).toBe(
      OTHER_BODY_NOTE,
    );
    expect(
      professionalBody(facts(fact("web.professional_body", null, { status: "not_found" }))),
    ).toEqual({ name: null, note: BODY_NOT_FOUND_NOTE });
    expect(professionalBody(facts())).toEqual({ name: null, note: BODY_NOT_FOUND_NOTE });
  });
  it("takes the good question from step 5", () => {
    expect(goodQuestion(SCRIPT_V1)).toBe(
      "When a client needs money for equipment or a tax bill, what do you do today?",
    );
  });
  it("builds the whole sheet from saved facts only", () => {
    const sheet = buildCallSheet(
      ltd,
      facts(
        fact("web.sectors", [
          { sector: "hospitality", quote: "q" },
          { sector: "not_a_sector", quote: "q" },
        ]),
      ),
      SCRIPT_V1,
      new Date("2031-05-01T00:00:00Z"),
    );
    expect(sheet.sectorsOnWebsite).toEqual(["hospitality"]);
    expect(sheet.openingReason).toContain("your website says you work with hospitality businesses");
    expect(buildCallSheet(ltd, facts(), SCRIPT_V1, new Date()).openingReason).not.toContain(
      "your website",
    );
  });
});

describe("one practice with several companies", () => {
  it("adds one line to the note, without names, only when there are siblings", () => {
    const f = facts(fact("ch.officers", [{ name: "PLACEHOLDER, Ada", role: "director" }]));
    const plain = askFor(ltd, f).askForNote;
    expect(askFor({ ...ltd, siblings: 0 }, f).askForNote).toBe(plain);
    expect(askFor({ ...ltd, siblings: 1 }, f).askForNote).toBe(
      `${plain} This practice has 1 other company at the same address with the same directors: one call covers them.`,
    );
    expect(askFor({ ...ltd, siblings: 3 }, f).askForNote).toContain(
      "This practice has 3 other companies at the same address with the same directors: one call covers them.",
    );
  });
});

describe("the reason for the call", () => {
  const estimate = (bySector: Record<string, number>, all: number, extra: FactRow[] = []) =>
    facts(
      fact("estimate.clients_in_sectors", { total: 1, bySector }, { is_estimate: true }),
      fact("estimate.clients", all, { is_estimate: true }),
      ...extra,
    );
  const whoAndWhy = "We help small businesses find finance. I'm calling because ";

  it("never repeats the sentence before it, and reads on after 'I'm calling because'", () => {
    const plain = buildCallSheet(ltd, facts(), SCRIPT_V1, new Date());
    expect(plain.openingReason).toBe(
      "you look after local small businesses, and I'd like to show you how we could help them find finance",
    );
    expect(whoAndWhy + plain.openingReason).not.toMatch(
      /find finance\. I'm calling because we help small businesses find finance/,
    );
  });

  it("names the leading sector at the office address, without a number and without calling them clients", () => {
    const sheet = buildCallSheet(
      ltd,
      estimate({ construction: 12, retail: 3 }, 40),
      SCRIPT_V1,
      new Date(),
    );
    expect(sheet.openingReason).toBe(
      "many of the businesses registered at your office address are in construction, and those are the kind of businesses we help find finance",
    );
    expect(sheet.openingReason).not.toMatch(/\d|your clients/);
    expect(sheet.firstMessage).toContain(
      "Many of the businesses registered at your office address are in construction. Those are the kind of businesses we help find finance.",
    );
    expect(sheet.firstMessage).not.toMatch(/your website/);
    expect(openingReason([], "recruitment")).toContain(
      "registered at your office address are recruitment agencies, and",
    );
    expect(openingReason([], "workshops_garages")).toContain("are workshops and garages, and");
  });

  it("says 'many' only when it is true, and prefers what the website says", () => {
    expect(leadingSector(estimate({ construction: 4 }, 10))).toBeNull(); // too few companies
    expect(leadingSector(estimate({ construction: 6 }, 100))).toBeNull(); // too small a share
    expect(leadingSector(estimate({ construction: 6, retail: 9 }, 30))).toBe("retail");
    expect(
      leadingSector(
        estimate({ construction: 20 }, 30, [fact("address.shared_office", { shared: true })]),
      ),
    ).toBeNull();
    expect(
      leadingSector(
        facts(fact("estimate.clients_in_sectors", { total: 9, bySector: { retail: 9 } })),
      ),
    ).toBeNull(); // no count of all companies
    const both = estimate({ construction: 12 }, 40, [
      fact("web.sectors", [{ sector: "hospitality", quote: "q" }]),
    ]);
    expect(buildCallSheet(ltd, both, SCRIPT_V1, new Date()).openingReason).toContain(
      "your website says you work with hospitality businesses",
    );
  });
});

describe("a firm that says it helps clients raise finance", () => {
  const web = (key: string, value: unknown, status: "found" | "not_found" = "found") =>
    fact(key, value, { status, source: "website" });
  it("opens with that, carries a tag, and is not asked about finance", () => {
    const f = facts(
      web("web.finance_offer", true),
      web("web.sectors", [{ sector: "retail", quote: "q" }]),
    );
    const sheet = buildCallSheet({ ...ltd, size_label: "not_confirmed" }, f, SCRIPT_V1, new Date());
    expect(sheet.openingReason).toBe(
      "your website says you help clients raise finance, and that is exactly what we do day to day",
    );
    expect(sheet.tags).toEqual(["Says it helps clients raise finance"]);
    expect(sheet.firstMessage).toContain(
      "I saw on your website that you help clients raise finance. That is exactly what we do day to day.",
    );
    expect(sheet.askOnCall.some((a) => a.topic === "finance_offer")).toBe(false);
    const findOut = sheet.script.steps.find((s) => s.id === "find_out")!;
    expect(findOut.say.join(" ")).not.toMatch(/financ|money|loan/i);
    // No product is named: the sentence must be true for every such website.
    expect(sheet.openingReason).not.toMatch(/loan|mortgage|invoice|asset|broker/i);
  });
  it("has no tag and the usual reason otherwise", () => {
    for (const f of [
      facts(),
      facts(web("web.finance_offer", false)),
      facts(web("web.finance_offer", null, "not_found")),
    ]) {
      const sheet = buildCallSheet(ltd, f, SCRIPT_V1, new Date());
      expect(sheet.tags).toEqual([]);
      expect(sheet.openingReason).not.toContain("raise finance");
    }
  });
});

describe("the script put together for one firm", () => {
  const web = (key: string, value: unknown, status: "found" | "not_found" = "found") =>
    fact(key, value, { status, source: "website" });
  const officers = fact("ch.officers", [{ name: "PLACEHOLDER, Ada", role: "director" }]);
  const everything = [
    web("web.is_accounting_practice", true),
    web("web.sectors", [{ sector: "retail", quote: "q" }]),
    web("web.finance_offer", false),
    web("web.professional_body", "AAT"),
  ];

  it("is one list: the reception line first as a side branch, then the numbered steps", () => {
    const sheet = buildCallSheet(
      { ...ltd, size_label: "solo" },
      facts(officers, ...everything),
      SCRIPT_V1,
      new Date(),
      1,
    );
    expect(sheet.script.version).toBe(1);
    expect(sheet.script.steps.map((s) => [s.id, s.number, s.branch])).toEqual([
      ["gatekeeper", null, true],
      ["who_and_why", 1, false],
      ["permission", 2, false],
      ["recording", 3, false],
      ["trust", 4, false],
      ["question", 5, false],
      ["offer", 6, false],
      ["next_step", 7, false],
      ["not_interested", 8, false],
    ]);
    // A name is known: ask for the person. The placeholder is left for the screen to fill.
    expect(sheet.script.steps[0]).toMatchObject({
      when: "If a receptionist or assistant answers",
      say: ["Could I speak to [name], please?"],
      instruction: "Do not pitch. Ask for the person by name.",
    });
    expect(sheet.script.steps[1].say[0]).toContain("[true reason from the firm's sheet]");
    expect(sheet.script.steps[3]).toMatchObject({
      instruction: "If no: do not record.",
      when: null,
    });
    expect(sheet.script.steps[8]).toMatchObject({
      when: "If they are not interested",
      instruction: "If yes: mark the firm as do not contact.",
    });
    expect(sheet.script.steps[5]).toMatchObject({
      say: ["When a client needs money for equipment or a tax bill, what do you do today?"],
      instruction: null,
    });
  });

  it("asks who looks after business clients when no name is known", () => {
    const sheet = buildCallSheet(
      { ...ltd, company_number: null, size_label: "solo" },
      facts(...everything),
      SCRIPT_V1,
      new Date(),
    );
    expect(sheet.script.steps[0]).toMatchObject({
      id: "gatekeeper",
      say: ["Who looks after services for your business clients?"],
      instruction: "Do not pitch. Ask for that person.",
    });
    expect(sheet.script.version).toBeNull();
  });

  it("adds a Find out step right after the open question, only with what is missing", () => {
    const sheet = buildCallSheet(
      { ...ltd, size_label: "not_confirmed" },
      facts(officers, web("web.is_accounting_practice", true)),
      SCRIPT_V1,
      new Date(),
    );
    const ids = sheet.script.steps.map((s) => s.id);
    expect(ids.indexOf("find_out")).toBe(ids.indexOf("question") + 1);
    expect(sheet.script.steps[ids.indexOf("find_out")]).toEqual({
      id: "find_out",
      title: "Find out",
      number: 6,
      branch: false,
      when: null,
      instruction: null,
      say: [
        "What kinds of businesses are most of your clients?",
        "How many people are in the practice?",
        "Which professional body are you a member of?",
      ],
    });
    expect(sheet.script.steps[ids.indexOf("offer")].number).toBe(7);
    // The same questions stay available for the notes form.
    expect(sheet.askOnCall.map((a) => a.topic)).toEqual([
      "sectors",
      "team_size",
      "finance_offer",
      "professional_body",
    ]);
    const none = buildCallSheet(
      { ...ltd, size_label: "solo" },
      facts(officers, ...everything),
      SCRIPT_V1,
      new Date(),
    );
    expect(none.script.steps.some((s) => s.id === "find_out")).toBe(false);
  });

  it("still reads a script saved in the older form, with only text", () => {
    const old = {
      steps: [{ id: "question", title: "Question", text: '"What do you do today?" If no: stop.' }],
      doubts: [],
      whenIfSomeoneElseAnswers: "",
    };
    const steps = assembleScript(old, { askForNames: [], askOnCall: [] }).steps;
    expect(steps[1]).toMatchObject({
      id: "question",
      number: 1,
      say: ["What do you do today?"],
      instruction: "If no: stop.",
    });
    expect(steps[0].id).toBe("gatekeeper");
  });
});

describe("questions for the call", () => {
  const web = (key: string, value: unknown, status: "found" | "not_found" = "found") =>
    fact(key, value, { status, source: "website" });
  it("asks nothing when nothing is missing", () => {
    const known = facts(
      web("web.is_accounting_practice", true),
      web("web.sectors", [{ sector: "retail", quote: "q" }]),
      web("web.finance_offer", false),
      web("web.professional_body", "AAT"),
    );
    expect(askOnCall({ ...ltd, size_label: "small_team" }, known, SCRIPT_V1)).toEqual([]);
    expect(
      buildCallSheet({ ...ltd, size_label: "solo" }, known, SCRIPT_V1, new Date()).askOnCall,
    ).toEqual([]);
  });
  it("turns each missing fact into one short question", () => {
    const ask = askOnCall(
      { ...ltd, size_label: "not_confirmed" },
      facts(web("web.sectors", null, "not_found")),
      SCRIPT_V1,
    );
    expect(ask.map((a) => a.topic)).toEqual([
      "is_practice",
      "sectors",
      "team_size",
      "finance_offer",
      "professional_body",
    ]);
    const by = Object.fromEntries(ask.map((a) => [a.topic, a.question]));
    expect(by.is_practice).toBe("Do you prepare accounts or tax returns for business clients?");
    expect(by.sectors).toBe("What kinds of businesses are most of your clients?");
    expect(by.team_size).toBe("How many people are in the practice?");
    expect(by.professional_body).toBe("Which professional body are you a member of?");
    // Finance is already asked by the script: the sheet points there and adds no second question.
    expect(by.finance_offer).toContain('step 5 of the script ("Question")');
    expect(by.finance_offer).not.toContain("?");
  });
  it("asks only about what is missing", () => {
    const some = facts(
      web("web.is_accounting_practice", true),
      web("web.finance_offer", null, "not_found"),
      web("web.professional_body", "ACCA"),
    );
    expect(
      askOnCall({ ...ltd, size_label: "larger_firm" }, some, SCRIPT_V1).map((a) => a.topic),
    ).toEqual(["sectors", "finance_offer"]);
  });
});

describe("with the database", () => {
  const world = testWorld();
  afterAll(() => world.cleanup());
  it("seeds version 1 once and reads the script and a call sheet", async () => {
    await ensureSeed();
    await ensureSeed();
    const script = await currentScript();
    expect(script.version).toBeGreaterThanOrEqual(1);
    expect(script.content.steps.length).toBeGreaterThanOrEqual(8);
    const id = await world.goodFirm({ sectors: ["construction"] });
    await world.fact(id, "ch.officers", [{ name: "PLACEHOLDER, Ada", role: "director" }]);
    await world.fact(id, "ch.owners", [
      { name: "Ada Placeholder", kind: "individual-person-with-significant-control" },
    ]);
    const sheet = await callSheet(id);
    expect(sheet.firmId).toBe(id);
    expect(sheet.askFor.map((a) => a.role)).toEqual(["Director and owner"]);
    expect(sheet.sectorsOnWebsite).toEqual(["construction"]);
    expect(sheet.professionalBody.name).toBeNull();
    expect(sheet.askForNote).not.toContain("one call covers them");
    // A second made-up company at the same made-up address with the same director.
    const other = await world.goodFirm();
    await world.fact(other, "ch.officers", [{ name: "PLACEHOLDER, Ada", role: "director" }]);
    const stranger = await world.goodFirm();
    await world.fact(stranger, "ch.officers", [{ name: "OTHER, Cy", role: "director" }]);
    for (const firm of [id, other, stranger]) {
      must(
        await db()
          .from("firm_office")
          .insert({
            firm_id: firm,
            postcode: "ZZ99 9ZZ",
            address_key: `zz made-up row ${world.cityKey}`,
            source: "companies_house",
          }),
      );
    }
    expect((await callSheet(id)).askForNote).toContain(
      "This practice has 1 other company at the same address with the same directors: one call covers them.",
    );
    expect((await callSheet(stranger)).askForNote).not.toContain("one call covers them");
    await expect(callSheet("00000000-0000-4000-8000-00000000dead")).rejects.toThrow(
      /firm not found/,
    );
  });
});
