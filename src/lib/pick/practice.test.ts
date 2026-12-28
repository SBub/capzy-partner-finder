import { describe, expect, it } from "vitest";
import type { FactRow } from "../facts";
import { groupPractices, peopleKeys, personKey } from "./practice";

function fact(key: string, value: unknown, status: "found" | "not_found" = "found"): FactRow {
  return {
    id: key,
    firm_id: "f",
    key: key as FactRow["key"],
    status,
    value,
    is_estimate: false,
    source: "companies_house",
    source_url: "https://registry.example/x",
    quote: null,
    page_snapshot_id: null,
    fetched_at: "2000-01-01T00:00:00Z",
    superseded_at: null,
    removed_at: null,
    removed_reason: null,
  };
}
const facts = (...rows: FactRow[]) => new Map(rows.map((r) => [r.key as string, r]));

describe("one person, however the register writes the name", () => {
  it("title, order, case and punctuation do not matter", () => {
    const key = personKey("PLACEHOLDER, Ada Mary");
    expect(key).toBe("ada mary placeholder");
    expect(personKey("Dr. Ada Mary Placeholder")).toBe(key);
    expect(personKey("  ada   MARY placeholder ")).toBe(key);
  });

  it("keeps hyphens and apostrophes, which are part of a name", () => {
    expect(personKey("O'PLACEHOLDER-SAMPLE, Bo")).toBe("bo o'placeholder-sample");
  });

  it("a single word, or a title with one word, is too little to say who it is", () => {
    expect(personKey("Placeholder")).toBeNull();
    expect(personKey("Mr Placeholder")).toBeNull();
    expect(personKey("")).toBeNull();
  });
});

describe("the people of a firm", () => {
  it("are its active officers and owners, each once", () => {
    const keys = peopleKeys(
      facts(
        fact("ch.officers", [
          { name: "PLACEHOLDER, Ada", role: "director" },
          { name: "SAMPLE, Bo", role: "secretary" },
        ]),
        fact("ch.owners", [
          { name: "Mrs Ada Placeholder", kind: "individual-person-with-significant-control" },
        ]),
      ),
    );
    expect(keys.sort()).toEqual(["ada placeholder", "bo sample"]);
  });

  it("a company that is an officer or an owner is not a person", () => {
    const keys = peopleKeys(
      facts(
        fact("ch.officers", [
          { name: "MADE UP SECRETARIES LIMITED", role: "corporate-secretary" },
          { name: "PLACEHOLDER, Ada", role: "director" },
        ]),
        fact("ch.owners", [
          {
            name: "Made Up Holdings Limited",
            kind: "corporate-entity-person-with-significant-control",
          },
          { name: "Made Up Trust Body", kind: "legal-person-person-with-significant-control" },
        ]),
      ),
    );
    expect(keys).toEqual(["ada placeholder"]);
  });

  it("a list that was not found, or is not a list, gives nobody", () => {
    expect(peopleKeys(facts(fact("ch.officers", null, "not_found")))).toEqual([]);
    expect(peopleKeys(facts(fact("ch.officers", { name: "PLACEHOLDER, Ada" })))).toEqual([]);
    expect(
      peopleKeys(facts(fact("ch.officers", [null, "text", { role: "director" }, { name: 7 }]))),
    ).toEqual([]);
    expect(peopleKeys(new Map())).toEqual([]);
  });
});

describe("which firms are one practice", () => {
  const firm = (id: string, addressKeys: string[], people: string[], sameAs: string[] = []) => ({
    id,
    addressKeys,
    people,
    sameAs,
  });

  it("needs the same address AND the same person: one of the two is not enough", () => {
    const g = groupPractices([
      firm("a", ["ZZ1 1ZZ|1"], ["ada placeholder"]),
      firm("b", ["ZZ1 1ZZ|1"], ["bo sample"]),
      firm("c", ["ZZ2 2ZZ|2"], ["ada placeholder"]),
    ]);
    expect([g.get("a"), g.get("b"), g.get("c")]).toEqual([["a"], ["b"], ["c"]]);
  });

  it("joins through a chain: a with b, b with c, so all three", () => {
    const g = groupPractices([
      firm("c", ["ZZ2 2ZZ|2"], ["bo sample"]),
      firm("b", ["ZZ1 1ZZ|1", "ZZ2 2ZZ|2"], ["ada placeholder", "bo sample"]),
      firm("a", ["ZZ1 1ZZ|1"], ["ada placeholder"]),
    ]);
    expect(g.get("a")).toEqual(["a", "b", "c"]);
    expect(g.get("c")).toBe(g.get("a"));
  });

  it("a person's decision 'same firm' joins two firms with nothing else in common; a firm outside the input is ignored", () => {
    const g = groupPractices([firm("a", [], [], ["b", "not-loaded"]), firm("b", [], [])]);
    expect(g.get("b")).toEqual(["a", "b"]);
    expect(g.has("not-loaded")).toBe(false);
  });
});
