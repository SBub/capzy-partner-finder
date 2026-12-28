import { describe, expect, it } from "vitest";
import { companyNameOnPage, companyNumbersOnPage } from "./company-number";

const numbers = (text: string) => companyNumbersOnPage(text).map((n) => n.number);

describe("company number printed on a firm's own website", () => {
  it.each([
    ["Example Accounting Ltd. Company number 01234567.", "01234567"],
    ["Company No: 01234567", "01234567"],
    ["Company Registration Number: 01234567 | VAT 123 4567 89", "01234567"],
    ["Registered in England and Wales No. 01234567", "01234567"],
    [
      "Registered in England & Wales under company number 01234567. Registered office: 12 Example Street",
      "01234567",
    ],
    ["Registered in Scotland, number SC123456", "SC123456"],
    [
      "Example LLP is a limited liability partnership registered in England and Wales (registered number oc123456)",
      "OC123456",
    ],
    ["Company Reg. 01234567", "01234567"],
    ["Registration No 01234567", "01234567"],
    ["Registered Company: 01234567", "01234567"],
  ])("%s", (text, want) => {
    expect(numbers(text)).toEqual([want]);
  });

  it("gives the exact text that shows the number", () => {
    const page =
      "Welcome. Example Accounting Ltd is registered in England and Wales, company number 01234567. Call us.";
    const [found] = companyNumbersOnPage(page);
    expect(found).toEqual({ number: "01234567", quote: "company number 01234567" });
    expect(page).toContain(found.quote);
  });

  it.each([
    ["a phone number", "Company enquiries: call 01632 960123 or 0163 2960 1234"],
    ["a number with no lead words", "Example Accounting 01234567"],
    ["a VAT number", "VAT registration number 123456789. VAT Reg No: 12345678"],
    ["a bank account", "Registered in England. Account number 12345678, sort code 00-00-00"],
    ["a longer number", "Company number 012345678"],
    ["a shorter number", "Company number 1234567"],
    ["a number written in pieces", "Company number 0123 4567 89"],
    ["a data protection registration", "ICO registration number ZA123456"],
    ["a membership number", "Registered in England. ICAEW firm number 12345678"],
    [
      "lead words far away",
      `Company number is shown at the foot of our letters and ${"other documents ".repeat(4)} 01234567`,
    ],
    ["another number in between", "Registered in England 2015, phone 01632 960123, ref 01234567"],
    ["nothing", ""],
  ])("does not take %s", (_what, text) => {
    expect(numbers(text)).toEqual([]);
  });

  it("returns every different number once", () => {
    const page =
      "Company number 01234567. Example Payroll Ltd, company number 07654321. Company No 01234567.";
    expect(numbers(page)).toEqual(["01234567", "07654321"]);
  });
});

describe("company name written on a firm's own website", () => {
  it.each([
    [
      "EXAMPLE ACCOUNTING LIMITED",
      "Welcome to Example Accounting, your local firm.",
      "Example Accounting",
    ],
    [
      "EXAMPLE ACCOUNTING LIMITED",
      "© 2026 Example   Accounting Ltd. All rights reserved",
      "Example   Accounting Ltd",
    ],
    [
      "SAMPLE & JONES LLP",
      "Sample and Jones LLP is a limited liability partnership",
      "Sample and Jones LLP",
    ],
    ["SAMPLE AND JONES LIMITED", "SAMPLE & JONES are chartered accountants", "SAMPLE & JONES"],
    [
      "EXAMPLE & CO. (ACCOUNTANTS) LIMITED",
      "trading name of Example & Co (Accountants) Limited.",
      "Example & Co (Accountants) Limited",
    ],
    ["EXAMPLE LIMITED", "Example Limited is registered in England", "Example Limited"],
    [
      "ACCOUNTING SERVICES LTD",
      "Accounting Services Ltd, 12 Example Street",
      "Accounting Services Ltd",
    ],
  ])("%s is found in: %s", (name, page, quote) => {
    expect(companyNameOnPage(page, name)).toBe(quote);
    expect(page).toContain(quote);
  });
  it.each([
    [
      "a longer, different company that shares one word",
      "EXAMPLE LIMITED",
      "Example Tax Consultants are based nearby. Example Bookkeeping Limited.",
    ],
    [
      "a one-word name without its legal ending",
      "EXAMPLE LIMITED",
      "For example, we help small businesses.",
    ],
    [
      "a name of common words without its legal ending",
      "ACCOUNTING SERVICES LIMITED",
      "We offer accounting services to small firms.",
    ],
    ["the same words in another order", "SAMPLE JONES LIMITED", "Jones Sample and partners"],
    [
      "a name that only starts the same",
      "EXAMPLE ACCOUNTING LIMITED",
      "Example Accountingworks is another firm",
    ],
    [
      "words that are far apart",
      "EXAMPLE ACCOUNTING LIMITED",
      "Example firm for all your accounting",
    ],
    [
      "a different company with one more word in the middle",
      "SAMPLE JONES LIMITED",
      "Sample Smith Jones Limited",
    ],
    [
      "a longer company name that starts the same",
      "EXAMPLE ACCOUNTING LIMITED",
      "Example Accounting Travel Ltd. Holidays for everyone.",
    ],
    ["an empty page", "EXAMPLE ACCOUNTING LIMITED", ""],
  ])("does not match %s", (_what, name, page) => {
    expect(companyNameOnPage(page, name)).toBeNull();
  });
});

describe("the full legal name, for a listing with nothing else in common", () => {
  const strict = (page: string) =>
    companyNameOnPage(page, "EXAMPLE ACCOUNTING LIMITED", "full_legal_name");
  it("needs the legal ending", () => {
    expect(strict("a trading name of Example Accounting Limited, registered in England")).toBe(
      "Example Accounting Limited",
    );
    expect(strict("© 2026 Example Accounting Ltd")).toBe("Example Accounting Ltd");
    expect(strict("Welcome. Example Accounting Ltd is here to help.")).toBe(
      "Example Accounting Ltd",
    );
    expect(strict("Welcome to Example Accounting, your local firm")).toBeNull();
  });
  it("does not take the end or the start of a longer company name", () => {
    expect(strict("Great Example Accounting Ltd")).toBeNull();
    expect(strict("Example Accounting Travel Ltd")).toBeNull();
  });
});
