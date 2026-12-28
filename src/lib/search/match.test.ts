import { describe, expect, it } from "vitest";
import { companyNumbersIn, compareFirmNames, decideMatch, matchSignals } from "./match";

const ch = {
  companyNumber: "01234567",
  name: "EXAMPLE ACCOUNTING LIMITED",
  postcode: "ZZ1 2AB",
  domain: "example-accounting.test",
  phone: "01632 960123",
};

describe("matching two records of a firm", () => {
  it("same company number: merge", () => {
    const s = matchSignals(ch, { companyNumber: "01234567", name: "Something Else" });
    expect(s).toEqual(["company_number"]);
    expect(decideMatch(s)).toBe("merge");
  });
  it("same place ID: merge", () => {
    expect(decideMatch(matchSignals({ placeId: "place-1" }, { placeId: "place-1" }))).toBe("merge");
  });
  it("two of website, phone, name + postcode: merge", () => {
    const s = matchSignals(ch, {
      name: "Example Accounting",
      postcode: "zz12ab",
      domain: "example-accounting.test",
    });
    expect(s.sort()).toEqual(["name_postcode", "website"]);
    expect(decideMatch(s)).toBe("merge");
    expect(
      decideMatch(
        matchSignals(ch, { phone: "+44 1632 960123", domain: "EXAMPLE-ACCOUNTING.test" }),
      ),
    ).toBe("merge");
  });
  it("exactly one: possible duplicate, no merge", () => {
    expect(decideMatch(matchSignals(ch, { name: "Example Accounting", postcode: "ZZ1 2AB" }))).toBe(
      "possible",
    );
    expect(
      decideMatch(
        matchSignals(ch, { phone: "01632 960123", name: "Other Name", postcode: "ZZ1 2AB" }),
      ),
    ).toBe("possible");
  });
  it("same name in another postcode, or same postcode with another name: nothing", () => {
    expect(decideMatch(matchSignals(ch, { name: "Example Accounting", postcode: "ZZ9 9ZZ" }))).toBe(
      "none",
    );
    expect(decideMatch(matchSignals(ch, { name: "Sample Bookkeeping", postcode: "ZZ1 2AB" }))).toBe(
      "none",
    );
  });
  it("a value missing on both sides is never a match", () => {
    expect(
      matchSignals(
        { name: "Example Accounting", postcode: "ZZ1 2AB" },
        { name: "Sample Bookkeeping" },
      ),
    ).toEqual([]);
    expect(matchSignals({}, {})).toEqual([]);
  });
});

describe("company number on the firm's own page", () => {
  it("finds a number written on the page", () => {
    const page =
      "Example Accounting Ltd is registered in England and Wales, company number 01234567. VAT 999 9999 99";
    expect(companyNumbersIn(page, ["01234567", "07654321"])).toEqual(["01234567"]);
    expect(companyNumbersIn("Registered no: oc123456.", ["OC123456"])).toEqual(["OC123456"]);
  });
  it("does not find a number inside a longer number", () => {
    expect(companyNumbersIn("Call 0012345678 today", ["01234567"])).toEqual([]);
    expect(companyNumbersIn("", ["01234567"])).toEqual([]);
  });
});

describe("is a Google listing's name the same firm as a Companies House name", () => {
  it.each([
    ["EXAMPLE ACCOUNTING LIMITED", "Example Accounting"],
    ["EXAMPLE & CO LIMITED", "Example and Co Chartered Accountants"],
    ["EXAMPLE ACCOUNTANCY SERVICES LTD", "Example Accountants"],
    ["SAMPLE JONES LLP", "Sample Jones Chartered Certified Accountants"],
    ["EXAMPLE ACCOUNTANTS LIMITED", "Example Accountants Exampleton"], // the listing adds the town
    ["EXAMPLE TAX ADVISERS LIMITED", "Example"], // one name is the start of the other
    ["SAMPLE JONES TAX LIMITED", "Sample Jones"],
  ])("%s = %s", (a, b) => {
    expect(compareFirmNames(a, b, ["Exampleton"])).toBe("same");
    expect(compareFirmNames(b, a, ["Exampleton"])).toBe("same");
  });
  it.each([
    ["EXAMPLE ACCOUNTING LIMITED", "Sample Accounting", "different"], // only filler in common
    ["EXAMPLE ACCOUNTANTS LIMITED", "Exampleton Accountants", "different"],
    ["AB ACCOUNTANTS LIMITED", "AB Taxis", "different"], // two letters are too short to be "the start of the other"
    ["SAMPLE JONES LIMITED", "Jones Sample Accountants", "weak"], // same words, other order
    ["EXAMPLE BOOKKEEPING LIMITED", "Sample Example Payroll", "weak"],
    ["EXAMPLE PAYROLL LIMITED", "Example Bookkeeping", "weak"], // sister companies are not the same firm
    ["ACCOUNTANTS LIMITED", "Chartered Accountants", "different"], // nothing distinctive at all
    ["EXAMPLE LIMITED", "", "different"],
  ])("%s vs %s: %s", (a, b, want) => {
    expect(compareFirmNames(a, b)).toBe(want);
  });
  it("without the town in the ignore list, the town is part of the name", () => {
    expect(compareFirmNames("EXAMPLE ACCOUNTANTS LIMITED", "Example Accountants Exampleton")).toBe(
      "same",
    ); // start of the other, 7 letters
    expect(compareFirmNames("AB ACCOUNTANTS LIMITED", "AB Accountants Exampleton")).toBe(
      "different",
    );
    expect(
      compareFirmNames("AB ACCOUNTANTS LIMITED", "AB Accountants Exampleton", ["Exampleton"]),
    ).toBe("same");
  });
});
