import { describe, expect, it } from "vitest";
import { splitSpoken } from "@/components/fill";
import { displayName, personName } from "@/components/names";

describe("showing a company name stored in capitals", () => {
  it("uses title case and keeps legal endings right", () => {
    expect(displayName("TEST & PARTNERS (ANYTOWN) LIMITED")).toBe(
      "Test & Partners (Anytown) Limited",
    );
    expect(displayName("EXAMPLE ACCOUNTANCY LTD")).toBe("Example Accountancy Ltd");
    expect(displayName("EXAMPLE AND SONS LLP")).toBe("Example and Sons LLP");
    expect(displayName("THE EXAMPLE CO UK LIMITED")).toBe("The Example Co UK Limited");
  });

  it("keeps initials and tokens with digits or dots in capitals", () => {
    expect(displayName("ZQ MADE-UP BOOKS LTD")).toBe("ZQ Made-Up Books Ltd");
    expect(displayName("KP PAYROLL AND TAX 4U LTD")).toBe("KP Payroll and Tax 4U Ltd");
    expect(displayName("A.B. EXAMPLE LIMITED")).toBe("A.B. Example Limited");
  });

  it("handles apostrophes, hyphens and Mc", () => {
    expect(displayName("O'NEIL TAXSAVER'S LTD")).toBe("O'Neil Taxsaver's Ltd");
    expect(displayName("SMITH-JONES MCDONALD LTD")).toBe("Smith-Jones McDonald Ltd");
  });

  it("leaves a name that already has small letters alone", () => {
    expect(displayName("Example Books Ltd")).toBe("Example Books Ltd");
    expect(displayName("eXample UK")).toBe("eXample UK");
  });
});

describe("telling spoken words from instructions in a script step", () => {
  it("splits speech and instructions in order", () => {
    expect(splitSpoken('"What do you do today?" Then listen.')).toEqual([
      { kind: "say", text: "What do you do today?" },
      { kind: "do", text: "Then listen." },
    ]);
    expect(splitSpoken('If someone else answers: "Who looks after it?" Don\'t pitch.')).toEqual([
      { kind: "do", text: "If someone else answers:" },
      { kind: "say", text: "Who looks after it?" },
      { kind: "do", text: "Don't pitch." },
    ]);
  });

  it("treats a text without quote marks, or with an unclosed one, as an instruction", () => {
    expect(splitSpoken("Record it and respect it.")).toEqual([
      { kind: "do", text: "Record it and respect it." },
    ]);
    expect(splitSpoken('Say "hello')).toEqual([
      { kind: "do", text: "Say" },
      { kind: "do", text: "hello" },
    ]);
  });
});

describe("showing a person the way you say the name", () => {
  it("turns the Companies House order into first name then surname", () => {
    expect(personName("EXAMPLE, Sam Lee")).toBe("Sam Example");
    expect(personName("O'NEIL-SMITH, Dr Alex")).toBe("Alex O'Neil-Smith");
    expect(personName("MCDONALD, JO")).toBe("Jo McDonald");
    expect(personName("NG, Li")).toBe("Li Ng");
  });

  it("keeps the order of a name without a comma", () => {
    expect(personName("SAM EXAMPLE")).toBe("Sam Example");
    expect(personName("Sam Example")).toBe("Sam Example");
  });
});
