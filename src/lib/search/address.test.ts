import { describe, expect, it } from "vitest";
import {
  addressKey,
  buildingPart,
  domainOf,
  normaliseName,
  normalisePhone,
  normalisePostcode,
} from "./address";

describe("normalisePostcode", () => {
  it("formats any spelling the same way", () => {
    expect(normalisePostcode("zz1 2ab")).toBe("ZZ1 2AB");
    expect(normalisePostcode("ZZ12AB")).toBe("ZZ1 2AB");
    expect(normalisePostcode(" zz99  9zz ")).toBe("ZZ99 9ZZ");
  });
  it("rejects what is not a postcode", () => {
    expect(normalisePostcode("ZZ1")).toBeNull();
    expect(normalisePostcode("")).toBeNull();
    expect(normalisePostcode(null)).toBeNull();
  });
});

describe("buildingPart", () => {
  it.each([
    ["12 Example Street", null, "12"],
    ["Suite 3, 12 Example Street", null, "12"],
    ["3rd Floor", "12 Example Street", "12"],
    ["First Floor, Example House", "12-14 Example Road", "12"],
    ["C/O Example Accounting Ltd", "12 Example Street", "12"],
    ["C/O Example Accounting Ltd 12 Example Street", null, "12"],
    ["12a Example St.", null, "12A"],
    ["Flat 2, 12 Example Street", null, "12"],
    ["Unit 4, Example Business Park", null, "UNIT 4"],
    ["Unit 7 Example Business Park", "Example Way", "UNIT 7"],
    ["Example House", "Example Lane", "EXAMPLE HOUSE"],
    ["Ground Floor, Example House", null, "EXAMPLE HOUSE"],
    ["", null, ""],
  ])("%s / %s -> %s", (l1, l2, want) => {
    expect(buildingPart(l1, l2)).toBe(want);
  });
});

describe("addressKey", () => {
  const key = (l1: string, pc: string, l2?: string) =>
    addressKey({ address_line_1: l1, address_line_2: l2, postal_code: pc });
  it("is the same for the same building written differently", () => {
    expect(key("12 Example Street", "ZZ1 2AB")).toBe("ZZ1 2AB|12");
    expect(key("Suite 5, 12 Example St", "zz12ab")).toBe("ZZ1 2AB|12");
    expect(key("C/O Example Accounting Ltd", "ZZ1 2AB", "12 Example Street")).toBe("ZZ1 2AB|12");
  });
  it("differs for another building in the same postcode", () => {
    expect(key("14 Example Street", "ZZ1 2AB")).not.toBe(key("12 Example Street", "ZZ1 2AB"));
    expect(key("Unit 4 Example Park", "ZZ1 2AB")).not.toBe(key("Unit 7 Example Park", "ZZ1 2AB"));
  });
  it("differs for the same number in another postcode", () => {
    expect(key("12 Example Street", "ZZ1 2AB")).not.toBe(key("12 Example Street", "ZZ1 2AC"));
  });
  it("is null without a postcode or a building", () => {
    expect(key("12 Example Street", "nope")).toBeNull();
    expect(key("", "ZZ1 2AB")).toBeNull();
  });
});

describe("names, websites, phones", () => {
  it("ignores company endings and punctuation in names", () => {
    expect(normaliseName("Example Accounting & Co. Ltd")).toBe("EXAMPLE ACCOUNTING");
    expect(normaliseName("THE EXAMPLE ACCOUNTING COMPANY LIMITED")).toBe("EXAMPLE ACCOUNTING");
    expect(normaliseName("Example Accounting LLP")).toBe(normaliseName("example accounting"));
  });
  it("reduces a web address to its domain", () => {
    expect(domainOf("https://www.example-accounting.test/contact?x=1")).toBe(
      "example-accounting.test",
    );
    expect(domainOf("Example-Accounting.test")).toBe("example-accounting.test");
    expect(domainOf(null)).toBeNull();
  });
  it("does not treat a shared site as the firm's own website", () => {
    expect(domainOf("https://www.facebook.com/exampleaccounting")).toBeNull();
    expect(domainOf("https://exampleaccounting.wixsite.com/home")).toBeNull();
  });
  it("compares phone numbers by digits", () => {
    expect(normalisePhone("+44 1632 960123")).toBe("01632960123");
    expect(normalisePhone("01632 960 123")).toBe("01632960123");
    expect(normalisePhone("123")).toBeNull();
  });
});
