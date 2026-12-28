import { describe, expect, it } from "vitest";
import { sizeWithSource, websiteStart } from "./index";

describe("where reading a firm's website starts", () => {
  it("at the saved address when it is on the saved domain", () => {
    expect(websiteStart("made-up-firm.example", "https://www.made-up-firm.example/home")).toEqual({
      domain: "made-up-firm.example",
      startUrl: "https://www.made-up-firm.example/home",
    });
    expect(websiteStart("made-up-firm.example", " http://made-up-firm.example/ ")).toEqual({
      domain: "made-up-firm.example",
      startUrl: "http://made-up-firm.example/",
    });
  });

  it("at the domain itself when the saved address is somewhere else, or is not a web address", () => {
    const home = { domain: "made-up-firm.example", startUrl: "https://made-up-firm.example/" };
    expect(websiteStart("made-up-firm.example", "https://elsewhere.example/page")).toEqual(home);
    expect(websiteStart("made-up-firm.example", "https://not-made-up-firm.example/")).toEqual(home);
    expect(websiteStart("made-up-firm.example", "made-up-firm.example/contact")).toEqual(home);
    expect(websiteStart("made-up-firm.example", "javascript:alert(1)")).toEqual(home);
    expect(websiteStart("made-up-firm.example", { not: "text" })).toEqual(home);
    expect(websiteStart("made-up-firm.example", null)).toEqual(home);
  });

  it("the domain is read the same with 'www.', capitals or a full address", () => {
    expect(websiteStart(" WWW.Made-Up-Firm.example ", null)?.domain).toBe("made-up-firm.example");
    expect(websiteStart("https://www.made-up-firm.example/about", null)?.domain).toBe(
      "made-up-firm.example",
    );
  });

  it("without a saved domain the address alone decides", () => {
    expect(websiteStart(null, "https://www.made-up-firm.example/contact")).toEqual({
      domain: "made-up-firm.example",
      startUrl: "https://www.made-up-firm.example/contact",
    });
  });

  it("nothing known: no start", () => {
    expect(websiteStart(null, null)).toBeNull();
    expect(websiteStart("", "")).toBeNull();
    expect(websiteStart(null, "made-up-firm.example")).toBeNull();
  });

  it("never this machine, a machine name or a bare network address", () => {
    for (const host of ["localhost", "intranet", "10.0.0.8", "printer.local", "db.internal"]) {
      expect(websiteStart(host, null), host).toBeNull();
      expect(websiteStart(null, `http://${host}/`), host).toBeNull();
    }
  });
});

describe("the size label is saved only with a source a person can open", () => {
  const officers = (
    count: number,
    source_url: string | null = "https://registry.example/officers",
  ) => ({
    key: "ch.officers",
    status: "found",
    value: Array.from({ length: count }, (_, i) => ({
      name: `PLACEHOLDER, Person${i}`,
      role: "director",
    })),
    source_url,
    fetched_at: "2000-01-01T00:00:00Z",
  });
  const count = (value: number) => ({
    value,
    source_url: "https://made-up-firm.example/team",
    fetched_at: "2000-02-02T00:00:00Z",
  });

  it("a head count on the website: the page it was read on is the source", () => {
    expect(sizeWithSource({ company_number: null }, undefined, count(4))).toEqual({
      decision: { label: "small_team", basis: { basis: "website", count: 4 } },
      basis: {
        value: { basis: "website", count: 4 },
        source_url: "https://made-up-firm.example/team",
        fetched_at: "2000-02-02T00:00:00Z",
      },
    });
  });

  it("no head count on the website: the directors on Companies House decide, with the officers page as the source", () => {
    expect(sizeWithSource({ company_number: "TEST0001" }, officers(1), null)).toEqual({
      decision: { label: "solo", basis: { basis: "companies_house_directors", count: 1 } },
      basis: {
        value: { basis: "companies_house_directors", count: 1 },
        source_url: "https://registry.example/officers",
        fetched_at: "2000-01-01T00:00:00Z",
      },
    });
  });

  it("an officers fact saved without a link gets the public officers page of that company", () => {
    const { basis } = sizeWithSource({ company_number: "TEST 0001" }, officers(2, null), null);
    expect(basis?.source_url).toBe(
      "https://find-and-update.company-information.service.gov.uk/company/TEST%200001/officers",
    );
  });

  it("a company secretary is not counted as one of the directors", () => {
    const withSecretary = officers(1);
    withSecretary.value.push({ name: "SAMPLE, Bo", role: "secretary" });
    expect(sizeWithSource({ company_number: "TEST0001" }, withSecretary, null).decision.label).toBe(
      "solo",
    );
  });

  it("one accountant on the website of a company with two directors is not 'solo': not confirmed, and no basis is saved", () => {
    expect(sizeWithSource({ company_number: "TEST0001" }, officers(2), count(1))).toEqual({
      decision: { label: "not_confirmed", basis: null },
      basis: null,
    });
  });

  it("nothing to go on: not confirmed", () => {
    expect(sizeWithSource({ company_number: "TEST0001" }, undefined, null)).toEqual({
      decision: { label: "not_confirmed", basis: null },
      basis: null,
    });
    expect(sizeWithSource({ company_number: null }, officers(1), null)).toEqual({
      decision: { label: "not_confirmed", basis: null },
      basis: null,
    });
  });
});
