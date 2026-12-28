import { describe, expect, it } from "vitest";
import type { FactRow } from "../facts";
import { LIST_RULES_V1, LIST_RULES_V2, LIST_RULES_V3 } from "../playbook/script-v1";
import { selectCallableGroup, type PhoneLookup } from "./phone";
import { SEARCH_SETTINGS } from "../search/settings";
import { groupPractices, personKey } from "./practice";
import {
  numberNeededAmong,
  buildReason,
  checkAll,
  failedCheck,
  missingInfo,
  parseListRules,
  selectGroup,
  tallyChecks,
  type Candidate,
} from "./rules";

const rules = parseListRules(LIST_RULES_V1);

function fact(key: string, value: unknown, status: "found" | "not_found" = "found"): FactRow {
  return {
    id: key,
    firm_id: "f",
    key: key as FactRow["key"],
    status,
    value,
    is_estimate: key.startsWith("estimate."),
    source: "derived",
    source_url: "https://registry.example/x",
    quote: null,
    page_snapshot_id: null,
    fetched_at: "2000-01-01T00:00:00Z",
    superseded_at: null,
    removed_at: null,
    removed_reason: null,
  };
}

let counter = 0;
function candidate(
  o: {
    id?: string;
    size?: "solo" | "small_team" | "not_confirmed";
    estimate?: number;
    clients?: number;
    sectors?: string[];
    facts?: FactRow[];
    drop?: string[];
    onCompaniesHouse?: boolean;
    over?: Partial<Candidate>;
  } = {},
): Candidate {
  const id = o.id ?? `id-${String(++counter).padStart(4, "0")}`;
  const onCh = o.onCompaniesHouse ?? true;
  const facts = new Map<string, FactRow>();
  const add = (f: FactRow) => facts.set(f.key, f);
  if (onCh) add(fact("ch.status", { status: "active", type: "ltd" }));
  if (onCh) add(fact("ch.sic_codes", [SEARCH_SETTINGS.accountingSic[0]]));
  add(fact("web.is_accounting_practice", true));
  if (o.sectors)
    add(
      fact(
        "web.sectors",
        o.sectors.map((sector) => ({ sector, quote: "q" })),
      ),
    );
  if (o.estimate !== undefined) {
    add(
      fact("estimate.clients_in_sectors", {
        total: o.estimate,
        bySector: { construction: o.estimate },
      }),
    );
    add(fact("estimate.clients", o.clients ?? o.estimate * 3));
  }
  for (const f of o.facts ?? []) add(f);
  for (const k of o.drop ?? []) facts.delete(k);
  return {
    firm: {
      id,
      name: `Made-Up Firm ${id}`,
      company_number: onCh ? `TEST${id}` : null,
      google_place_id: onCh ? null : `TEST${id}`,
      website_domain: `${id}.example`,
      legal_form: "ltd",
      size_label: o.size ?? "solo",
    },
    facts,
    status: "new",
    inEarlierGroup: false,
    isExistingPartner: false,
    isDoNotContact: false,
    ...o.over,
  };
}

describe("the yes/no checks", () => {
  it("passes a good firm", () => {
    expect(failedCheck(candidate(), rules)).toBeNull();
    expect(failedCheck(candidate({ onCompaniesHouse: false }), rules)).toBeNull();
  });
  it("leaves a firm out for each thing we know against it", () => {
    const out = (c: Candidate) => failedCheck(c, rules);
    expect(out(candidate({ facts: [fact("ch.status", { status: "dissolved" })] }))).toMatch(
      /not active/,
    );
    expect(out(candidate({ facts: [fact("web.is_accounting_practice", false)] }))).toMatch(
      /not an accounting practice/,
    );
    expect(out(candidate({ facts: [fact("web.national_chain", true)] }))).toMatch(/chain/);
    expect(out(candidate({ facts: [fact("web.finance_offer", true)] }))).toMatch(/finance/);
    expect(out(candidate({ over: { isExistingPartner: true } }))).toMatch(/partner/);
    expect(out(candidate({ over: { isDoNotContact: true } }))).toMatch(/do not contact/);
    expect(out(candidate({ over: { status: "no_answer" } }))).toMatch(/contacted/);
    expect(out(candidate({ over: { inEarlierGroup: true } }))).toMatch(/earlier group/);
    expect(
      out(
        candidate({
          facts: [
            fact("ch.owners", [
              {
                name: "Made-Up Holdings",
                kind: "corporate-entity-person-with-significant-control",
              },
            ]),
          ],
        }),
      ),
    ).toMatch(/another company/);
  });
  it("does not leave a firm out because information is missing", () => {
    const out = (c: Candidate) => failedCheck(c, rules);
    expect(out(candidate({ size: "not_confirmed" }))).toBeNull();
    // On Companies House as an active accounting firm: the website may be unread or silent.
    expect(out(candidate({ drop: ["web.is_accounting_practice"] }))).toBeNull();
    expect(
      out(candidate({ facts: [fact("web.is_accounting_practice", null, "not_found")] })),
    ).toBeNull();
    // The website confirms a practice: Companies House facts may be missing.
    expect(out(candidate({ drop: ["ch.status", "ch.sic_codes"] }))).toBeNull();
  });
  it("still needs one fact that says it is an accounting firm", () => {
    const out = (c: Candidate) => failedCheck(c, rules);
    const nothing = /nothing confirms/;
    // Only a map listing, website not read or silent.
    expect(
      out(candidate({ onCompaniesHouse: false, drop: ["web.is_accounting_practice"] })),
    ).toMatch(nothing);
    expect(
      out(
        candidate({
          onCompaniesHouse: false,
          facts: [fact("web.is_accounting_practice", null, "not_found")],
        }),
      ),
    ).toMatch(nothing);
    // On Companies House, but with another business code, or with no status, and no website to confirm it.
    expect(
      out(
        candidate({
          drop: ["web.is_accounting_practice"],
          facts: [fact("ch.sic_codes", ["00000"])],
        }),
      ),
    ).toMatch(nothing);
    expect(out(candidate({ drop: ["web.is_accounting_practice", "ch.sic_codes"] }))).toMatch(
      nothing,
    );
    expect(out(candidate({ drop: ["web.is_accounting_practice", "ch.status"] }))).toMatch(nothing);
  });
  it("does not leave a firm out for things that are only unknown", () => {
    expect(
      failedCheck(
        candidate({
          facts: [
            fact("web.finance_offer", null, "not_found"),
            fact("web.national_chain", null, "not_found"),
          ],
        }),
        rules,
      ),
    ).toBeNull();
    expect(
      failedCheck(
        candidate({ facts: [fact("web.finance_offer", false), fact("web.national_chain", false)] }),
        rules,
      ),
    ).toBeNull();
    expect(
      failedCheck(
        candidate({
          facts: [
            fact("ch.owners", [
              { name: "Ada Placeholder", kind: "individual-person-with-significant-control" },
            ]),
          ],
        }),
        rules,
      ),
    ).toBeNull();
    expect(
      failedCheck(candidate({ facts: [fact("web.professional_body", null, "not_found")] }), rules),
    ).toBeNull();
  });
  it("applies a minimum estimate only when the rules set one", () => {
    const withMin = { ...rules, minClientEstimate: 5 };
    expect(failedCheck(candidate({ estimate: 3 }), withMin)).toMatch(/minimum/);
    expect(failedCheck(candidate({ estimate: 5 }), withMin)).toBeNull();
    expect(failedCheck(candidate({ estimate: 3 }), rules)).toBeNull();
  });
});

describe("selectGroup", () => {
  it("takes the best 10 of each type and orders the list by the estimate", () => {
    const cands: Candidate[] = [];
    for (let i = 1; i <= 14; i++)
      cands.push(
        candidate({ id: `solo-${String(i).padStart(2, "0")}`, size: "solo", estimate: i }),
      );
    for (let i = 1; i <= 12; i++)
      cands.push(
        candidate({
          id: `team-${String(i).padStart(2, "0")}`,
          size: "small_team",
          estimate: i * 10,
        }),
      );
    const sel = selectGroup(cands, rules);
    expect(sel.members).toHaveLength(20);
    expect(sel.note).toBeNull();
    expect(sel.members.filter((m) => m.slot === "solo")).toHaveLength(10);
    expect(sel.members.map((m) => m.position)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(sel.members[0].firm_id).toBe("team-12");
    expect(sel.members.some((m) => m.firm_id === "solo-04")).toBe(false);
    expect(sel.members.some((m) => m.firm_id === "team-02")).toBe(false);
    // Position follows the estimate across both types: solo 14 sits between team 2 (20) and team 1 (10), which is not in.
    const ids = sel.members.map((m) => m.firm_id);
    expect(ids.indexOf("team-03")).toBeLessThan(ids.indexOf("solo-14"));
  });

  it("gives the same order whatever order the firms arrive in", () => {
    const cands = [
      candidate({ id: "b", estimate: 5 }),
      candidate({ id: "a", estimate: 5 }),
      candidate({ id: "c", estimate: 9, size: "small_team" }),
      candidate({ id: "e", sectors: ["retail"] }),
      candidate({ id: "d", sectors: ["retail", "construction"] }),
      candidate({ id: "g" }),
      candidate({ id: "f" }),
      candidate({ id: "z", estimate: 0 }),
    ];
    const first = selectGroup(cands, rules).members.map((m) => m.firm_id);
    expect(first).toEqual(["c", "a", "b", "z", "d", "e", "f", "g"]);
    expect(selectGroup([...cands].reverse(), rules).members.map((m) => m.firm_id)).toEqual(first);
  });

  it("takes fewer and says so, never fills a place with a firm that failed", () => {
    const cands = [
      ...Array.from({ length: 7 }, (_, i) => candidate({ id: `s${i}`, size: "solo", estimate: i })),
      ...Array.from({ length: 13 }, (_, i) =>
        candidate({ id: `t${i}`, size: "small_team", estimate: i }),
      ),
      candidate({
        id: "weak-1",
        size: "solo",
        estimate: 999,
        facts: [fact("web.finance_offer", true)],
      }),
    ];
    const sel = selectGroup(cands, rules);
    expect(sel.members).toHaveLength(17);
    expect(sel.note).toBe("Only 7 solo firms passed the checks.");
    expect(sel.members.some((m) => m.firm_id.startsWith("weak"))).toBe(false);
    const one = selectGroup([candidate({ size: "solo" })], rules);
    expect(one.note).toBe(
      "Only 1 solo firm passed the checks. Only 0 team firms passed the checks.",
    );
  });

  it("lets firms of unconfirmed size fill only the places the two types left empty", () => {
    const solos = Array.from({ length: 7 }, (_, i) =>
      candidate({ id: `s${i}`, size: "solo", estimate: i + 1 }),
    );
    const teams = Array.from({ length: 13 }, (_, i) =>
      candidate({ id: `t${i}`, size: "small_team", estimate: i + 1 }),
    );
    const unknown = Array.from({ length: 5 }, (_, i) =>
      candidate({ id: `u${i}`, size: "not_confirmed", estimate: 900 + i }),
    );
    const sel = selectGroup([...unknown, ...solos, ...teams], rules);
    expect(sel.members).toHaveLength(20);
    expect(sel.passed).toEqual({ solo: 7, small_team: 13, not_confirmed: 5 });
    // 7 solo + 10 team are all in; only 3 places were empty, and the best 3 unknown firms take them.
    expect(sel.members.filter((m) => m.slot === "solo")).toHaveLength(7);
    expect(sel.members.filter((m) => m.slot === "small_team")).toHaveLength(10);
    expect(
      sel.members
        .filter((m) => m.slot === "not_confirmed")
        .map((m) => m.firm_id)
        .sort(),
    ).toEqual(["u2", "u3", "u4"]);
    // Same ordering for everyone: their large estimates put them first in the list.
    expect(sel.members[0].firm_id).toBe("u4");
    expect(sel.note).toBe(
      "Only 7 solo firms passed the checks. 3 firms have a size we could not confirm; ask on the call.",
    );

    // With both types full, no unknown firm gets in, however large its estimate.
    const full = selectGroup(
      [
        ...unknown,
        ...Array.from({ length: 10 }, (_, i) =>
          candidate({ id: `S${i}`, size: "solo", estimate: 1 }),
        ),
        ...teams,
      ],
      rules,
    );
    expect(full.members.some((m) => m.slot === "not_confirmed")).toBe(false);
    expect(full.note).toBeNull();
    expect(selectGroup([unknown[0]], rules).note).toMatch(
      /1 firm has a size we could not confirm; ask on the call\.$/,
    );
  });

  it("counts who passes with full information and who has something to ask", () => {
    const complete = candidate({
      sectors: ["retail"],
      facts: [fact("web.professional_body", "AAT")],
    });
    const gaps = candidate({ size: "not_confirmed", drop: ["web.is_accounting_practice"] });
    const bad = candidate({ facts: [fact("web.national_chain", true)] });
    expect(missingInfo(complete)).toEqual(["finance_offer"]);
    expect(missingInfo(gaps)).toEqual([
      "is_practice",
      "sectors",
      "team_size",
      "professional_body",
      "finance_offer",
    ]);
    expect(tallyChecks([complete, gaps, bad, bad], rules)).toEqual({
      total: 4,
      passed: 2,
      fullInformation: 1,
      somethingToAsk: 1,
      passedBySize: { solo: 1, not_confirmed: 1 },
      missingCounts: { is_practice: 1, sectors: 1, team_size: 1, professional_body: 1 },
      leftOut: { "national chain": 2 },
    });
  });

  it("uses the sector weights of the rules", () => {
    const a = candidate({
      id: "a",
      facts: [fact("estimate.clients_in_sectors", { total: 10, bySector: { retail: 10 } })],
    });
    const b = candidate({
      id: "b",
      facts: [fact("estimate.clients_in_sectors", { total: 6, bySector: { construction: 6 } })],
    });
    expect(selectGroup([a, b], rules).members.map((m) => m.firm_id)).toEqual(["a", "b"]);
    const weighted = { ...rules, sectorWeights: { ...rules.sectorWeights, construction: 2 } };
    expect(selectGroup([a, b], weighted).members.map((m) => m.firm_id)).toEqual(["b", "a"]);
  });

  it("ignores an estimate at a shared office", () => {
    const shared = candidate({
      id: "shared",
      estimate: 500,
      facts: [fact("address.shared_office", { shared: true, companiesAtAddress: 700 })],
    });
    const normal = candidate({ id: "normal", estimate: 2 });
    const sel = selectGroup([shared, normal], rules);
    expect(sel.members.map((m) => m.firm_id)).toEqual(["normal", "shared"]);
    expect(sel.members[1].reason).toMatch(/^No client estimate/);
  });
});

describe("the reason sentence", () => {
  it("is built only from the saved numbers and sectors", () => {
    expect(
      buildReason({
        firmId: "x",
        slot: "solo",
        estimate: { total: 17, weighted: 17, clients: 42 },
        sectors: ["construction", "retail"],
      }),
    ).toBe(
      "About 42 active companies are registered at this firm's address (estimate), 17 in Capzy's sectors, and its website names construction and retail.",
    );
    expect(
      buildReason({
        firmId: "x",
        slot: "solo",
        estimate: { total: 1, weighted: 1, clients: null },
        sectors: [],
      }),
    ).toBe(
      "About 1 active company in Capzy's sectors is registered at this firm's address (estimate), and none of Capzy's sectors was found on its website; sectors are to ask on the call.",
    );
    expect(
      buildReason({
        firmId: "x",
        slot: "small_team",
        estimate: null,
        sectors: ["workshops_garages", "healthcare", "recruitment"],
      }),
    ).toBe(
      "No client estimate for this firm, and its website names workshops and garages, healthcare and recruitment agencies.",
    );
  });
  it("says what is missing and never credits a website with something it did not confirm", () => {
    const est = { total: 4, weighted: 4, clients: 9 };
    expect(
      buildReason({ firmId: "x", slot: "not_confirmed", estimate: null, sectors: ["retail"] }),
    ).toBe(
      "No client estimate for this firm, and its website names retail; team size is to ask on the call.",
    );
    const unread = buildReason({
      firmId: "x",
      slot: "not_confirmed",
      estimate: est,
      sectors: [],
      known: { websiteConfirms: false, websiteRead: false },
    });
    expect(unread).toBe(
      "About 9 active companies are registered at this firm's address (estimate), 4 in Capzy's sectors; it is registered on Companies House as an accounting firm, and no website of this firm has been read, so sectors and team size are to ask on the call.",
    );
    expect(unread).not.toMatch(/website (names|shows|confirms)|was found on its website/);
    const silent = buildReason({
      firmId: "x",
      slot: "solo",
      estimate: null,
      sectors: [],
      known: { websiteConfirms: false, websiteRead: true },
    });
    expect(silent).toBe(
      "No client estimate for this firm; it is registered on Companies House as an accounting firm, and its website does not say whether it is an accounting practice, so sectors are to ask on the call.",
    );
    // Through the whole selection: a firm known only from Companies House gets the honest sentence.
    const sel = selectGroup(
      [candidate({ size: "not_confirmed", drop: ["web.is_accounting_practice"] })],
      rules,
    );
    expect(sel.members[0]).toMatchObject({ slot: "not_confirmed" });
    expect(sel.members[0].reason).toMatch(
      /registered on Companies House as an accounting firm, and no website of this firm has been read/,
    );
  });
});

describe("one practice, one place", () => {
  const officers = (...names: string[]) =>
    fact(
      "ch.officers",
      names.map((name) => ({ name, role: "director" })),
    );
  const at = (address: string, o: Parameters<typeof candidate>[0], over: Partial<Candidate> = {}) =>
    candidate({ ...o, over: { addressKeys: [address], ...over } });
  const same = "same practice as another firm in the list";

  it("reads one person the same in both spellings", () => {
    expect(personKey("PLACEHOLDER, Ada Mary")).toBe(personKey("Mrs Ada Mary Placeholder"));
    expect(personKey("PLACEHOLDER, Ada")).not.toBe(personKey("PLACEHOLDER, Bo"));
    expect(personKey("Ada")).toBeNull();
  });

  it("joins firms that share an address and a person, or that a person marked as the same", () => {
    const g = groupPractices([
      { id: "a", addressKeys: ["1 made-up row"], people: ["ada placeholder"], sameAs: [] },
      {
        id: "b",
        addressKeys: ["1 made-up row"],
        people: ["ada placeholder", "bo sample"],
        sameAs: [],
      },
      { id: "c", addressKeys: ["1 made-up row"], people: ["cy other"], sameAs: [] },
      { id: "d", addressKeys: ["9 far lane"], people: ["ada placeholder"], sameAs: [] },
      { id: "e", addressKeys: [], people: [], sameAs: ["d", "not-in-the-pool"] },
    ]);
    expect(g.get("a")).toEqual(["a", "b"]);
    expect(g.get("c")).toEqual(["c"]); // same address, other people
    expect(g.get("d")).toEqual(["d", "e"]); // same person elsewhere is not enough; the link is
  });

  it("keeps one firm of a practice and leaves the others out", () => {
    const first = at("1 made-up row", {
      id: "p1",
      estimate: 50,
      facts: [officers("PLACEHOLDER, Ada")],
    });
    const second = at("1 made-up row", {
      id: "p2",
      estimate: 50,
      facts: [
        fact("ch.owners", [
          { name: "Mrs Ada Placeholder", kind: "individual-person-with-significant-control" },
        ]),
      ],
    });
    const neighbour = at("1 made-up row", {
      id: "p3",
      estimate: 40,
      facts: [officers("OTHER, Cy")],
    });
    const sel = selectGroup([second, neighbour, first], rules);
    expect(sel.members.map((m) => m.firm_id)).toEqual(["p1", "p3"]);
    expect(checkAll([first, second, neighbour], rules).get("p2")).toBe(same);
    expect(tallyChecks([first, second, neighbour], rules).leftOut).toEqual({ [same]: 1 });
    // A company as a shared officer does not make two firms one practice.
    const corp = (id: string) =>
      at("2 made-up row", {
        id,
        facts: [
          fact("ch.officers", [{ name: "Made-Up Secretaries Ltd", role: "corporate-secretary" }]),
        ],
      });
    expect(selectGroup([corp("c1"), corp("c2")], rules).members).toHaveLength(2);
  });

  it("prefers the firm whose website was read, then the larger estimate, then the older company, then the lower id", () => {
    const o = officers("PLACEHOLDER, Ada");
    const kept = (...cs: Candidate[]) => selectGroup(cs, rules).members.map((m) => m.firm_id);
    const born = (d: string) => fact("ch.incorporated_on", d);
    // Website read beats a larger estimate. (The unread one passes through its Companies House code.)
    expect(
      kept(
        at("a", { id: "x1", estimate: 900, facts: [o], drop: ["web.is_accounting_practice"] }),
        at("a", { id: "x2", estimate: 5, facts: [o] }),
      ),
    ).toEqual(["x2"]);
    expect(
      kept(
        at("a", { id: "x1", estimate: 5, facts: [o] }),
        at("a", { id: "x2", estimate: 9, facts: [o] }),
      ),
    ).toEqual(["x2"]);
    expect(
      kept(
        at("a", { id: "x1", estimate: 5, facts: [o, born("2015-03-01")] }),
        at("a", { id: "x2", estimate: 5, facts: [o, born("2009-07-01")] }),
      ),
    ).toEqual(["x2"]);
    expect(
      kept(
        at("a", { id: "x2", estimate: 5, facts: [o] }),
        at("a", { id: "x1", estimate: 5, facts: [o] }),
      ),
    ).toEqual(["x1"]);
    // A firm that fails by itself never takes the place of its sibling.
    expect(
      kept(
        at("a", { id: "x1", estimate: 900, facts: [o, fact("web.national_chain", true)] }),
        at("a", { id: "x2", estimate: 5, facts: [o] }),
      ),
    ).toEqual(["x2"]);
  });

  it("never picks a sibling of a firm that is in a group, or that we must not call", () => {
    const o = officers("PLACEHOLDER, Ada");
    const inGroup = at("a", { id: "g1", facts: [o] }, { inEarlierGroup: true });
    const sibling = at("a", { id: "g2", facts: [o] });
    const linked = candidate({ id: "g3", over: { sameAs: ["g1"] } });
    const v = checkAll([inGroup, sibling, linked], rules);
    expect(v.get("g1")).toBe("already in an earlier group");
    expect(v.get("g2")).toBe("same practice as a firm in an earlier group");
    expect(v.get("g3")).toBe("same practice as a firm in an earlier group");
    expect(selectGroup([inGroup, sibling, linked], rules).members).toEqual([]);
    for (const over of [
      { isDoNotContact: true },
      { isExistingPartner: true },
      { status: "no_answer" },
    ]) {
      const blocked = at("b", { id: "n1", facts: [o] }, over);
      expect(checkAll([blocked, at("b", { id: "n2", facts: [o] })], rules).get("n2")).toBe(
        "same practice as a firm we must not call",
      );
    }
  });

  it("treats an undecided possible duplicate as the same firm, and names it honestly", () => {
    const company = candidate({ id: "d1", estimate: 40, over: { possibleSameAs: ["d2"] } });
    const listing = candidate({
      id: "d2",
      onCompaniesHouse: false,
      sectors: ["retail"],
      over: { possibleSameAs: ["d1"] },
    });
    const apart = candidate({ id: "d3", onCompaniesHouse: false });
    const sel = selectGroup([listing, company, apart], rules);
    expect(sel.members.map((m) => m.firm_id)).toEqual(["d1", "d3"]);
    expect(checkAll([company, listing, apart], rules).get("d2")).toBe(
      "possible duplicate of another firm in the list",
    );
    expect(tallyChecks([company, listing, apart], rules).leftOut).toEqual({
      "possible duplicate of another firm in the list": 1,
    });
    // Tied by a link, the Companies House firm is kept first, even when only the listing's website was read
    // and whichever has more; the same holds for a link a person confirmed.
    const unread = candidate({
      id: "d5",
      drop: ["web.is_accounting_practice"],
      over: { possibleSameAs: ["d6"] },
    });
    const readListing = candidate({
      id: "d6",
      onCompaniesHouse: false,
      sectors: ["retail", "construction"],
    });
    expect(selectGroup([readListing, unread], rules).members.map((m) => m.firm_id)).toEqual(["d5"]);
    expect(
      selectGroup(
        [readListing, { ...unread, possibleSameAs: [], sameAs: ["d6"] }],
        rules,
      ).members.map((m) => m.firm_id),
    ).toEqual(["d5"]);
    // Two map listings tied by a link fall back to the usual order.
    const l1 = candidate({ id: "d7", onCompaniesHouse: false, over: { possibleSameAs: ["d8"] } });
    const l2 = candidate({ id: "d8", onCompaniesHouse: false, sectors: ["retail"], estimate: 3 });
    expect(selectGroup([l1, l2], rules).members.map((m) => m.firm_id)).toEqual(["d8"]);
    // One direction of the flag is enough.
    expect(selectGroup([company, { ...listing, possibleSameAs: [] }], rules).members).toHaveLength(
      1,
    );
    // Without a flag (a person said "different": the link is not loaded) both stay.
    expect(
      selectGroup(
        [
          { ...company, possibleSameAs: [] },
          { ...listing, possibleSameAs: [] },
        ],
        rules,
      ).members,
    ).toHaveLength(2);

    // The duplicate stays out while its sibling is in a group, or must not be called.
    expect(checkAll([{ ...company, inEarlierGroup: true }, listing], rules).get("d2")).toBe(
      "possible duplicate of a firm in an earlier group",
    );
    expect(checkAll([{ ...company, isDoNotContact: true }, listing], rules).get("d2")).toBe(
      "possible duplicate of a firm we must not call",
    );
    expect(checkAll([{ ...company, status: "no_answer" }, listing], rules).get("d2")).toBe(
      "possible duplicate of a firm we must not call",
    );

    // An established tie keeps its own wording, also when a flag exists next to it.
    const tied = candidate({ id: "d4", over: { sameAs: ["d1"], possibleSameAs: ["d1"] } });
    expect(checkAll([company, tied], rules).get("d4")).toBe(
      "same practice as another firm in the list",
    );
  });
});

describe("a firm takes a place only if it can be phoned", () => {
  const phoneRules = parseListRules(LIST_RULES_V2);
  const phone = fact("web.phone", "01632 960000"); // a range kept for made-up numbers
  const officers = fact("ch.officers", [{ name: "PLACEHOLDER, Ada", role: "director" }]);
  const lookupFrom =
    (
      answers: Record<string, "map_listing" | "none" | "not_checked">,
      log: string[] = [],
    ): PhoneLookup =>
    async (id) => {
      log.push(id);
      return {
        via: answers[id] ?? "none",
        placeId: answers[id] ? `TESTPLACE-${id}` : null,
        requested: answers[id] !== undefined,
      };
    };

  it("is switched on by version 2 of the rules and off in version 1", () => {
    expect(rules.needsPhone).toBe(false);
    expect(phoneRules.needsPhone).toBe(true);
    const silent = candidate({ id: "v1", over: { callable: "none" } });
    expect(checkAll([silent], rules).get("v1")).toBeNull();
    expect(checkAll([silent], phoneRules).get("v1")).toBe("no phone number found");
  });

  it("a firm without a number takes no place and goes to the number-needed list, in list order", async () => {
    const withPhone = candidate({ id: "c1", estimate: 5, facts: [phone] });
    const best = candidate({ id: "c2", estimate: 900, sectors: ["retail"] });
    const second = candidate({ id: "c3", estimate: 800 });
    const chain = candidate({ id: "c4", estimate: 700, facts: [fact("web.national_chain", true)] });
    const sel = await selectCallableGroup(
      [best, second, withPhone, chain],
      phoneRules,
      lookupFrom({}),
    );
    expect(sel.members.map((m) => m.firm_id)).toEqual(["c1"]);
    expect(sel.note).toBe(
      "Only 1 solo firm passed the checks. Only 0 team firms passed the checks.",
    );
    expect(tallyChecks(sel.candidates, phoneRules).leftOut).toEqual({
      "no phone number found": 2,
      "national chain": 1,
    });
    const needed = numberNeededAmong(sel.candidates, phoneRules, 20);
    // Only firms that pass every other check are listed: the chain is not.
    expect(needed.map((n) => n.firmId)).toEqual(["c2", "c3"]);
    expect(needed[0]).toMatchObject({
      name: "Made-Up Firm c2",
      sizeLabel: "solo",
      estimate: { total: 900 },
    });
    expect(needed[0].reason).toContain("its website names retail");
    expect(numberNeededAmong(sel.candidates, phoneRules, 1).map((n) => n.firmId)).toEqual(["c2"]);
  });

  it("counts the website number of a sister company, and asks nobody for that practice", async () => {
    const kept = candidate({
      id: "s1",
      estimate: 50,
      facts: [officers],
      over: { addressKeys: ["1 made-up row"] },
    });
    const sisterWithPhone = candidate({
      id: "s2",
      estimate: 5,
      facts: [officers, phone],
      over: { addressKeys: ["1 made-up row"] },
    });
    const log: string[] = [];
    const sel = await selectCallableGroup([kept, sisterWithPhone], phoneRules, lookupFrom({}, log));
    expect(sel.members.map((m) => m.firm_id)).toEqual(["s1"]);
    expect(log).toEqual([]);
    expect(sel.requests).toBe(0);
  });

  it("accepts a number on the live map listing, and asks only as far down the order as needed", async () => {
    const small = { ...phoneRules, soloCount: 2, teamCount: 0, groupSize: 2 };
    const cands = [
      candidate({ id: "m1", estimate: 90 }), // listing has a number
      candidate({ id: "m2", estimate: 80 }), // listing has none
      candidate({ id: "m3", estimate: 70, facts: [phone] }),
      candidate({ id: "m4", estimate: 60 }), // never reached
      candidate({ id: "m5", estimate: 50 }),
    ];
    const log: string[] = [];
    const sel = await selectCallableGroup(
      cands,
      small,
      lookupFrom({ m1: "map_listing", m2: "none", m4: "map_listing" }, log),
    );
    expect(sel.members.map((m) => m.firm_id)).toEqual(["m1", "m3"]);
    expect(log).toEqual(["m1", "m2"]);
    expect(sel.requests).toBe(2);
    expect(sel.asked.get("m1")).toEqual({
      via: "map_listing",
      placeId: "TESTPLACE-m1",
      requested: true,
    });
    expect(numberNeededAmong(sel.candidates, small, 20).map((n) => n.firmId)).toEqual(["m2"]);
  });

  it("reports a lookup that failed as not checked, and does not call it 'no number'", async () => {
    const small = { ...phoneRules, soloCount: 1, teamCount: 0, groupSize: 1 };
    const cands = [
      candidate({ id: "e1", estimate: 90 }),
      candidate({ id: "e2", estimate: 10, facts: [phone] }),
    ];
    const sel = await selectCallableGroup(cands, small, lookupFrom({ e1: "not_checked" }));
    expect(sel.members.map((m) => m.firm_id)).toEqual(["e2"]);
    expect(sel.notChecked).toBe(1);
    expect(sel.note).toBe(
      "1 firm was left out because the map listing could not be asked for a phone number; pick again later.",
    );
    expect(tallyChecks(sel.candidates, small).leftOut).toEqual({
      "phone number could not be checked": 1,
    });
    expect(numberNeededAmong(sel.candidates, small, 20)).toEqual([]);
  });
});

describe("finance: only a lender or broker is left out (rules version 3)", () => {
  const v3 = { ...parseListRules(LIST_RULES_V3), needsPhone: false };
  it("keeps a firm whose website says it helps clients raise finance, in the usual order and without a bonus", () => {
    expect(parseListRules(LIST_RULES_V3)).toMatchObject({
      financeOfferLeavesOut: false,
      needsPhone: true,
    });
    expect(rules.financeOfferLeavesOut).toBe(true);
    const helper = candidate({ id: "h1", estimate: 5, facts: [fact("web.finance_offer", true)] });
    const plain = candidate({ id: "h2", estimate: 9 });
    expect(failedCheck(helper, rules)).toBe("offers finance itself");
    expect(failedCheck(helper, v3)).toBeNull();
    expect(selectGroup([helper, plain], v3).members.map((m) => m.firm_id)).toEqual(["h2", "h1"]);
  });
  it("leaves out a firm that is itself a lender or finance broker, under every version", () => {
    const lender = candidate({
      id: "l1",
      facts: [fact("web.finance_offer", true), fact("web.is_lender_or_broker", true)],
    });
    expect(failedCheck(lender, v3)).toBe("is itself a lender or finance broker");
    expect(failedCheck(lender, rules)).toBe("is itself a lender or finance broker");
    expect(tallyChecks([lender], v3).leftOut).toEqual({
      "is itself a lender or finance broker": 1,
    });
    // Not found, or found as "no": the firm stays.
    expect(
      failedCheck(candidate({ facts: [fact("web.is_lender_or_broker", null, "not_found")] }), v3),
    ).toBeNull();
    expect(
      failedCheck(candidate({ facts: [fact("web.is_lender_or_broker", false)] }), v3),
    ).toBeNull();
  });
});
