import { describe, expect, it } from "vitest";
import { groupPractices } from "./practice";
import { practiceKeys } from "./practice-keys";

const firm = (id: string, address: string, person: string, sameAs: string[] = []) => ({
  id,
  addressKeys: [address],
  people: [person],
  sameAs,
});

describe("the practice key the database uses for 'one practice, one call'", () => {
  it("a firm alone carries no key", () => {
    const firms = [
      firm("b", "ZZ1 1ZZ|1", "ada placeholder"),
      firm("a", "ZZ2 2ZZ|2", "bo placeholder"),
    ];
    expect(practiceKeys(["a", "b"], groupPractices(firms))).toEqual([
      { firm_id: "a", key: null },
      { firm_id: "b", key: null },
    ]);
  });

  it("every company of a practice carries the same key: the smallest id among them", () => {
    const firms = [
      firm("m", "ZZ1 1ZZ|1", "ada placeholder"),
      firm("c", "ZZ1 1ZZ|1", "ada placeholder"),
      firm("x", "ZZ1 1ZZ|1", "bo placeholder"),
      firm("z", "ZZ9 9ZZ|9", "cy placeholder", ["x"]),
    ];
    const keys = Object.fromEntries(
      practiceKeys(["c", "m", "x", "z"], groupPractices(firms)).map((k) => [k.firm_id, k.key]),
    );
    // Same address and same person: one practice. Same address, another person: not.
    expect(keys).toEqual({ c: "c", m: "c", x: "x", z: "x" });
  });

  it("the key does not depend on the order the firms were read in", () => {
    const firms = [
      firm("b", "ZZ1 1ZZ|1", "ada placeholder"),
      firm("a", "ZZ1 1ZZ|1", "ada placeholder"),
    ];
    const forward = practiceKeys(["a", "b"], groupPractices(firms));
    const backward = practiceKeys(["a", "b"], groupPractices([...firms].reverse()));
    expect(forward).toEqual(backward);
    expect(forward).toEqual([
      { firm_id: "a", key: "a" },
      { firm_id: "b", key: "a" },
    ]);
  });
});
