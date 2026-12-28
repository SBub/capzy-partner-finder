import { describe, expect, it } from "vitest";
import { FACT, SECTOR_LABEL, SECTORS } from "@/lib/facts";

describe("fact keys", () => {
  it("are all different: two names for one key would let one fact overwrite another", () => {
    const keys = Object.values(FACT);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("say where the fact comes from in their first part", () => {
    for (const key of Object.values(FACT))
      expect(key).toMatch(/^(ch|address|estimate|web|derived)\.[a-z_]+$/);
  });
});

describe("sectors", () => {
  it("have no duplicates and each has a label for the screen", () => {
    expect(new Set(SECTORS).size).toBe(SECTORS.length);
    expect(Object.keys(SECTOR_LABEL).sort()).toEqual([...SECTORS].sort());
    for (const sector of SECTORS) expect(SECTOR_LABEL[sector].trim()).not.toBe("");
  });
});
