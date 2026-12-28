/**
 * B, second part. The rule "which firms are one practice" exists twice: in TypeScript
 * (src/lib/pick/practice.ts, used to pick a list) and in SQL (practice_firms, used for every call
 * decision since migration 20261228233000). Two copies of a rule drift apart unless something
 * compares them. This file builds made-up firms for each case that matters and asks both.
 *
 * Every row is made-up (names and addresses carry the marker of this run) and removed afterwards.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, must } from "@/lib/db";
import type { FactRow } from "@/lib/facts";
import { groupPractices, peopleKeys, personKey } from "@/lib/pick/practice";
import { makeWorld, marker, type World } from "./helpers";

let world: World;
const tag = [...marker().toLowerCase()]
  .map((c) => String.fromCharCode(97 + parseInt(c, 16)))
  .join("");

type Person = { name: unknown; role?: unknown; kind?: unknown };
type Spec = {
  label: string;
  addresses: string[];
  officers?: Person[] | "not_found" | "not_a_list";
  owners?: Person[];
  /** The officers fact was removed by a check, or replaced by a newer one. */
  officersState?: "removed" | "superseded";
};

// A surname that only this run uses, so no real firm can share a person with these made-up ones.
const sur = (n: string) => `Zzaudit${tag}${n}`;
const addr = (n: string) => `zzaudit-${tag}|${n} made-up street`;

const SPECS: Spec[] = [
  // 1. the plain case, written two ways: "SURNAME, First Middle" and "Mr First Middle Surname"
  {
    label: "pair-a",
    addresses: [addr("one")],
    officers: [{ name: `${sur("pair").toUpperCase()}, Ann Mary`, role: "director" }],
  },
  {
    label: "pair-b",
    addresses: [addr("one")],
    owners: [
      { name: `Mrs Ann Mary ${sur("pair")}`, kind: "individual-person-with-significant-control" },
    ],
  },
  // 2. same address, other people: not a practice
  {
    label: "neighbour",
    addresses: [addr("one")],
    officers: [{ name: `${sur("other")}, Bob`, role: "director" }],
  },
  // 3. same person, other address: not a practice
  {
    label: "elsewhere",
    addresses: [addr("two")],
    officers: [{ name: `${sur("pair")}, Ann Mary`, role: "director" }],
  },
  // 4. a chain: A and B share one address and person, B and C another address and another person
  {
    label: "chain-a",
    addresses: [addr("three")],
    officers: [{ name: `${sur("chainone")}, Cat`, role: "director" }],
  },
  {
    label: "chain-b",
    addresses: [addr("three"), addr("four")],
    officers: [
      { name: `${sur("chainone")}, Cat`, role: "secretary" },
      { name: `${sur("chaintwo")}, Dan`, role: "llp-member" },
    ],
  },
  {
    label: "chain-c",
    addresses: [addr("four")],
    officers: [{ name: `Dr Dan ${sur("chaintwo")}`, role: "llp-designated-member" }],
  },
  // 5. a company as director or owner is not a person
  {
    label: "corp-a",
    addresses: [addr("five")],
    officers: [{ name: `${sur("holdings")} Group Limited`, role: "corporate-director" }],
  },
  {
    label: "corp-b",
    addresses: [addr("five")],
    owners: [
      {
        name: `${sur("holdings")} Group Limited`,
        kind: "corporate-entity-person-with-significant-control",
      },
    ],
  },
  {
    label: "legal-a",
    addresses: [addr("five")],
    owners: [
      { name: `${sur("trust")} Family`, kind: "legal-person-person-with-significant-control" },
    ],
  },
  {
    label: "legal-b",
    addresses: [addr("five")],
    officers: [{ name: `${sur("trust")} Family`, role: "director" }],
  },
  // 6. a one-word name is too short to trust
  {
    label: "short-a",
    addresses: [addr("six")],
    officers: [{ name: sur("mononym"), role: "director" }],
  },
  {
    label: "short-b",
    addresses: [addr("six")],
    officers: [{ name: `Mr ${sur("mononym")}`, role: "director" }],
  },
  // 7. accents, hyphens, apostrophes, digits and stray punctuation
  {
    label: "accent-a",
    addresses: [addr("seven")],
    officers: [{ name: `${sur("élodie").toUpperCase()}, Zoë O'Neil-Smith`, role: "director" }],
  },
  {
    label: "accent-b",
    addresses: [addr("seven")],
    officers: [{ name: `zoë  o'neil-smith (2) ${sur("élodie")}.`, role: "director" }],
  },
  {
    label: "accent-c",
    addresses: [addr("seven")],
    officers: [{ name: `${sur("elodie")}, Zoe ONeil Smith`, role: "director" }],
  },
  // 8. facts that do not count: removed by a check, replaced, not found, not a list, entries of the wrong shape
  {
    label: "gone-a",
    addresses: [addr("eight")],
    officers: [{ name: `${sur("gone")}, Eve`, role: "director" }],
  },
  {
    label: "gone-removed",
    addresses: [addr("eight")],
    officers: [{ name: `${sur("gone")}, Eve`, role: "director" }],
    officersState: "removed",
  },
  {
    label: "gone-superseded",
    addresses: [addr("eight")],
    officers: [{ name: `${sur("gone")}, Eve`, role: "director" }],
    officersState: "superseded",
  },
  { label: "gone-not-found", addresses: [addr("eight")], officers: "not_found" },
  { label: "gone-not-a-list", addresses: [addr("eight")], officers: "not_a_list" },
  {
    label: "gone-odd-shapes",
    addresses: [addr("eight")],
    officers: [{ name: 42 }, { name: `${sur("gone")}, Eve`, role: 7 }, { name: null }],
  },
  // 9. a firm with no office, and one with no people
  {
    label: "no-office",
    addresses: [],
    officers: [{ name: `${sur("pair")}, Ann Mary`, role: "director" }],
  },
  { label: "no-people", addresses: [addr("one")] },
  // 10. two firms a person marked as the same firm (no shared address or person)
  {
    label: "linked-a",
    addresses: [addr("nine")],
    officers: [{ name: `${sur("linkone")}, Fay`, role: "director" }],
  },
  {
    label: "linked-b",
    addresses: [addr("ten")],
    officers: [{ name: `${sur("linktwo")}, Gus`, role: "director" }],
  },
];

const ids = new Map<string, string>();
const facts = new Map<string, Map<string, FactRow>>();
const sqlPractices = new Map<string, string[]>();
let tsPractices = new Map<string, string[]>();

beforeAll(async () => {
  world = await makeWorld();
  const now = new Date().toISOString();
  for (const spec of SPECS) {
    const firm = await world.firm({ label: `Rule ${spec.label}` });
    ids.set(spec.label, firm.id);
    if (spec.addresses.length > 0) {
      must(
        await db()
          .from("firm_office")
          .insert(
            spec.addresses.map((address_key) => ({
              firm_id: firm.id,
              postcode: "ZZAUDIT",
              address_key,
              source: "companies_house",
            })),
          ),
      );
    }
    const rows: Record<string, unknown>[] = [];
    const base = {
      firm_id: firm.id,
      source: "companies_house",
      source_url: "https://registry.example/made-up",
      fetched_at: now,
    };
    if (spec.officers === "not_found")
      rows.push({ ...base, key: "ch.officers", status: "not_found", value: null });
    else if (spec.officers === "not_a_list")
      rows.push({
        ...base,
        key: "ch.officers",
        status: "found",
        value: { name: `${sur("gone")}, Eve`, role: "director" },
      });
    else if (spec.officers) {
      rows.push({
        ...base,
        key: "ch.officers",
        status: "found",
        value: spec.officers,
        removed_at: spec.officersState === "removed" ? now : null,
        removed_reason: spec.officersState === "removed" ? "made-up" : null,
        superseded_at: spec.officersState === "superseded" ? now : null,
      });
    }
    if (spec.owners) rows.push({ ...base, key: "ch.owners", status: "found", value: spec.owners });
    if (rows.length > 0) must(await db().from("fact").insert(rows));
  }
  const [la, lb] = [ids.get("linked-a")!, ids.get("linked-b")!].sort();
  must(
    await db()
      .from("firm_link")
      .insert({
        firm_a: la,
        firm_b: lb,
        matched_on: ["made-up"],
        state: "same",
        decided_by: "ZZAUDIT Person A",
      }),
  );

  // The TypeScript rule, fed the way refreshPracticeKeys feeds it: current, found, not removed facts.
  const all = [...ids.values()];
  const current = must(
    await db()
      .from("fact")
      .select("*")
      .in("firm_id", all)
      .in("key", ["ch.officers", "ch.owners"])
      .eq("status", "found")
      .is("superseded_at", null)
      .is("removed_at", null),
  ) as FactRow[];
  for (const f of current) facts.set(f.firm_id, (facts.get(f.firm_id) ?? new Map()).set(f.key, f));
  tsPractices = groupPractices(
    SPECS.map((spec) => {
      const id = ids.get(spec.label)!;
      const sameAs = id === la ? [lb] : id === lb ? [la] : [];
      return {
        id,
        addressKeys: spec.addresses,
        people: peopleKeys(facts.get(id) ?? new Map()),
        sameAs,
      };
    }),
  );

  // The SQL rule, asked firm by firm.
  for (const id of all) {
    const rows = must(await db().rpc("practice_firms", { p_firm_id: id })) as string[];
    sqlPractices.set(id, [...rows].sort());
  }
});
afterAll(() => world.cleanup());

const label = (id: string) => [...ids.entries()].find(([, v]) => v === id)?.[0] ?? id;
const named = (m: Map<string, string[]>) =>
  Object.fromEntries(
    SPECS.map((s) => [s.label, (m.get(ids.get(s.label)!) ?? []).map(label).sort()]),
  );

describe("B. the SQL rule and the TypeScript rule for 'one practice' agree", () => {
  it("both give the same practice for every made-up firm", () => {
    expect(named(sqlPractices)).toEqual(named(tsPractices));
  });

  it("and the answer is the expected one, case by case (so the two cannot agree on a wrong answer)", () => {
    const got = named(sqlPractices);
    expect(got["pair-a"]).toEqual(["pair-a", "pair-b"]);
    expect(got["neighbour"]).toEqual(["neighbour"]);
    expect(got["elsewhere"]).toEqual(["elsewhere"]);
    expect(got["chain-a"]).toEqual(["chain-a", "chain-b", "chain-c"]);
    expect(got["chain-c"]).toEqual(["chain-a", "chain-b", "chain-c"]);
    for (const alone of [
      "corp-a",
      "corp-b",
      "legal-a",
      "short-a",
      "short-b",
      "no-office",
      "no-people",
    ]) {
      expect(got[alone], alone).toEqual([alone]);
    }
    expect(got["accent-a"]).toEqual(["accent-a", "accent-b"]);
    expect(got["accent-c"]).toEqual(["accent-c"]);
    // An entry with a real name counts even when its role is not text; entries without a text name are skipped.
    expect(got["gone-a"]).toEqual(["gone-a", "gone-odd-shapes"]);
    for (const alone of ["gone-removed", "gone-superseded", "gone-not-found", "gone-not-a-list"]) {
      expect(got[alone], alone).toEqual([alone]);
    }
    expect(got["linked-a"]).toEqual(["linked-a", "linked-b"]);
  });

  it("a saved practice key still joins firms, and a missing key separates nobody", async () => {
    const [a, b] = await world.sisters({ keyed: false });
    const lone = await world.firm({ label: "Rule Keyed Only" });
    must(await db().from("firm").update({ practice_key: a.id }).in("id", [a.id, lone.id]));
    const rows = must(await db().rpc("practice_firms", { p_firm_id: b.id })) as string[];
    expect([...rows].sort()).toEqual([a.id, b.id, lone.id].sort());
  });

  it("the two name rules sort the same names together", async () => {
    const names = [
      "SMITHSON, Ann Mary",
      "Mrs Ann Mary Smithson",
      "ann  mary smithson",
      "Smithson Ann",
      "Ann Smithson",
      "O'NEIL-SMITH, Zoë",
      "zoë o'neil-smith",
      "Zoe ONeil Smith",
      "Dr. Zoë O'Neil - Smith",
      "Prof Sir Dame Example",
      "Example",
      "",
      "  ",
      "12345",
      "A B",
      "B A",
      "a-b",
      "Mr A",
      "Ms Élodie Ångström",
      "ÅNGSTRÖM, ÉLODIE",
      "Ann Mary Smithson 2",
      "Smithson, Ann (Mary)",
      "ann_mary smithson",
      "Ann\tMary\nSmithson",
    ];
    const sql = new Map<string, string | null>();
    for (const name of names)
      sql.set(name, must(await db().rpc("person_key", { p_name: name })) as string | null);
    for (const x of names) {
      // Too short to trust in one rule means too short in the other.
      expect(sql.get(x) === null, `"${x}"`).toBe(personKey(x) === null);
      for (const y of names) {
        const same = personKey(x) !== null && personKey(x) === personKey(y);
        expect(sql.get(x) !== null && sql.get(x) === sql.get(y), `"${x}" and "${y}"`).toBe(same);
      }
    }
  });
});
