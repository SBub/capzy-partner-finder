import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activeOfficers,
  activeOwners,
  allCompaniesAt,
  chPacer,
  companiesAtPostcodeUrl,
  companyByNumber,
  companyUrl,
  lastAccountsType,
  officersUrl,
  ownersUrl,
  searchCompanies,
} from "./companies-house";

type Request = { url: URL; headers: Record<string, string> };
let requests: Request[] = [];

/** A made-up register: answers each request from `reply`, and remembers what was asked. */
function register(reply: (url: URL) => { status?: number; body?: unknown }) {
  requests = [];
  vi.stubGlobal("fetch", async (input: string, init?: { headers?: Record<string, string> }) => {
    const url = new URL(input);
    requests.push({ url, headers: init?.headers ?? {} });
    const { status = 200, body = {} } = reply(url);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });
}

const realGap = chPacer.minGapMs;
beforeAll(() => {
  chPacer.minGapMs = 0;
});
afterAll(() => {
  chPacer.minGapMs = realGap;
});
beforeEach(() => vi.stubEnv("COMPANIES_HOUSE_API_KEY", " made-up-key "));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const company = (n: number) => ({
  company_name: `MADE UP ${n} LIMITED`,
  company_number: `TEST${String(n).padStart(4, "0")}`,
  company_status: "active",
  company_type: "ltd",
});

describe("searching the register", () => {
  it("asks for active companies at the location, one business code at a time", async () => {
    register(() => ({ body: { hits: 2, items: [company(1), company(2)] } }));
    const page = await searchCompanies({ location: "ZZ1", sic: "00001", start: 500, size: 500 });
    expect(page).toEqual({ hits: 2, items: [company(1), company(2)] });
    const asked = requests[0].url;
    expect(asked.pathname).toBe("/advanced-search/companies");
    expect(Object.fromEntries(asked.searchParams)).toEqual({
      location: "ZZ1",
      company_status: "active",
      size: "500",
      start_index: "500",
      sic_codes: "00001",
    });
  });

  it("without a business code none is sent", async () => {
    register(() => ({ body: { hits: 0, items: [] } }));
    await searchCompanies({ location: "ZZ1 1ZZ", start: 0, size: 10 });
    expect(requests[0].url.searchParams.has("sic_codes")).toBe(false);
  });

  it("'nothing found' (404) is an empty page, not an error", async () => {
    register(() => ({ status: 404 }));
    expect(await searchCompanies({ location: "ZZ1", start: 0, size: 10 })).toEqual({
      hits: 0,
      items: [],
    });
  });

  it("signs every request with the key as the user name and an empty password", async () => {
    register(() => ({ body: {} }));
    await searchCompanies({ location: "ZZ1", start: 0, size: 10 });
    expect(requests[0].headers.Authorization).toBe(
      `Basic ${Buffer.from("made-up-key:").toString("base64")}`,
    );
  });

  it("without the key it stops before any request is made", async () => {
    vi.stubEnv("COMPANIES_HOUSE_API_KEY", "  ");
    register(() => ({ body: {} }));
    await expect(searchCompanies({ location: "ZZ1", start: 0, size: 10 })).rejects.toThrow(
      "COMPANIES_HOUSE_API_KEY is empty",
    );
    expect(requests).toEqual([]);
  });

  it("an error names the kind of request, never the company number or the key", async () => {
    register(() => ({ status: 401 }));
    const error = await lastAccountsType("TEST0001").catch((e: Error) => e);
    expect((error as Error).message).toBe("Companies House /company/{number}: HTTP 401");
  });

  it("every company at a postcode: reads on while pages come back full", async () => {
    const full = Array.from({ length: 5000 }, (_, i) => company(i));
    register((url) =>
      url.searchParams.get("start_index") === "0"
        ? { body: { hits: 5003, items: full } }
        : { body: { hits: 5003, items: [company(5000), company(5001), company(5002)] } },
    );
    const all = await allCompaniesAt("ZZ1 1ZZ");
    expect(all).toHaveLength(5003);
    expect(requests.map((r) => r.url.searchParams.get("start_index"))).toEqual(["0", "5000"]);
  });

  it("every company at a postcode: one short page is one request", async () => {
    register(() => ({ body: { hits: 2, items: [company(1), company(2)] } }));
    expect(await allCompaniesAt("ZZ1 1ZZ")).toHaveLength(2);
    expect(requests).toHaveLength(1);
  });
});

describe("the people of a company", () => {
  it("officers: only active ones, name and role only, in a stable order", async () => {
    register(() => ({
      body: {
        total_results: 4,
        items: [
          {
            name: "SAMPLE, Bo",
            officer_role: "secretary",
            date_of_birth: { month: 1, year: 1970 },
            address: { locality: "Nowhere" },
          },
          { name: "PLACEHOLDER, Ada", officer_role: "director" },
          { name: "GONE, Cy", officer_role: "director", resigned_on: "1999-01-01" },
          { officer_role: "director" },
          { name: "NOROLE, Di" },
        ],
      },
    }));
    expect(await activeOfficers("TEST0001")).toEqual([
      { name: "NOROLE, Di", role: "officer" },
      { name: "PLACEHOLDER, Ada", role: "director" },
      { name: "SAMPLE, Bo", role: "secretary" },
    ]);
  });

  it("officers: a long list is read page by page", async () => {
    const people = (count: number, from: number) =>
      Array.from({ length: count }, (_, i) => ({
        name: `PLACEHOLDER, Person${String(from + i).padStart(3, "0")}`,
        officer_role: "director",
      }));
    register((url) => ({
      body: {
        total_results: 130,
        items: url.searchParams.get("start_index") === "0" ? people(100, 0) : people(30, 100),
      },
    }));
    expect(await activeOfficers("TEST0001")).toHaveLength(130);
    expect(requests.map((r) => r.url.searchParams.get("start_index"))).toEqual(["0", "100"]);
  });

  it("officers: exactly 100 does not ask for a second, empty page", async () => {
    register(() => ({
      body: {
        total_results: 100,
        items: Array.from({ length: 100 }, (_, i) => ({ name: `PLACEHOLDER, Person${i}` })),
      },
    }));
    expect(await activeOfficers("TEST0001")).toHaveLength(100);
    expect(requests).toHaveLength(1);
  });

  it("no list at all (404) is null, which is not the same as an empty list", async () => {
    register(() => ({ status: 404 }));
    expect(await activeOfficers("TEST0001")).toBeNull();
    expect(await activeOwners("TEST0001")).toBeNull();
    register(() => ({ body: { total_results: 0, items: [] } }));
    expect(await activeOfficers("TEST0001")).toEqual([]);
    expect(await activeOwners("TEST0001")).toEqual([]);
  });

  it("owners: only current ones, name and kind only", async () => {
    register(() => ({
      body: {
        total_results: 4,
        items: [
          {
            name: "Mrs Ada Placeholder",
            kind: "individual-person-with-significant-control",
            nationality: "Made-up",
          },
          {
            name: "Made Up Holdings Limited",
            kind: "corporate-entity-person-with-significant-control",
          },
          {
            name: "Mr Left Earlier",
            kind: "individual-person-with-significant-control",
            ceased_on: "1999-01-01",
          },
          {
            name: "Mr Ceased Flag",
            kind: "individual-person-with-significant-control",
            ceased: true,
          },
          { name: "Nokind Person" },
        ],
      },
    }));
    expect(await activeOwners("TEST0001")).toEqual([
      {
        name: "Made Up Holdings Limited",
        kind: "corporate-entity-person-with-significant-control",
      },
      { name: "Mrs Ada Placeholder", kind: "individual-person-with-significant-control" },
      { name: "Nokind Person", kind: "unknown" },
    ]);
    expect(requests[0].url.pathname).toBe("/company/TEST0001/persons-with-significant-control");
  });
});

describe("one company by its number", () => {
  it("the type of the last accounts, or null when none were filed or the company is unknown", async () => {
    register(() => ({ body: { accounts: { last_accounts: { type: "dormant" } } } }));
    expect(await lastAccountsType("TEST0001")).toBe("dormant");
    register(() => ({ body: { accounts: {} } }));
    expect(await lastAccountsType("TEST0001")).toBeNull();
    register(() => ({ status: 404 }));
    expect(await lastAccountsType("TEST0001")).toBeNull();
  });

  it("comes back in the shape of a search result", async () => {
    register(() => ({
      body: {
        company_name: "MADE UP ONE LIMITED",
        company_number: "TEST0001",
        company_status: "active",
        type: "ltd",
        date_of_creation: "2000-01-01",
        sic_codes: ["00001"],
        registered_office_address: {
          premises: "12",
          address_line_1: "Invented Road",
          postal_code: "ZZ1 1ZZ",
        },
      },
    }));
    expect(await companyByNumber("TEST0001")).toEqual({
      company_name: "MADE UP ONE LIMITED",
      company_number: "TEST0001",
      company_status: "active",
      company_type: "ltd",
      date_of_creation: "2000-01-01",
      sic_codes: ["00001"],
      registered_office_address: {
        premises: "12",
        address_line_1: "12 Invented Road",
        postal_code: "ZZ1 1ZZ",
      },
    });
  });

  it("does not write the house number twice when the first line already starts with it", async () => {
    register(() => ({
      body: {
        company_name: "MADE UP ONE LIMITED",
        company_number: "TEST0001",
        registered_office_address: { premises: "Unit 3", address_line_1: "unit 3 Invented Yard" },
      },
    }));
    const found = await companyByNumber("TEST0001");
    expect(found?.registered_office_address?.address_line_1).toBe("unit 3 Invented Yard");
    expect(found).toMatchObject({ company_status: "unknown", company_type: "other" });
  });

  it("an unknown number, or an answer without a name, is null", async () => {
    register(() => ({ status: 404 }));
    expect(await companyByNumber("TEST0404")).toBeNull();
    register(() => ({ body: { company_number: "TEST0001" } }));
    expect(await companyByNumber("TEST0001")).toBeNull();
  });
});

describe("links a person can open", () => {
  it("point at the public website, never at the API", () => {
    const site = "https://find-and-update.company-information.service.gov.uk";
    expect(companyUrl("TEST0001")).toBe(`${site}/company/TEST0001`);
    expect(officersUrl("TEST0001")).toBe(`${site}/company/TEST0001/officers`);
    expect(ownersUrl("TEST0001")).toBe(`${site}/company/TEST0001/persons-with-significant-control`);
    expect(companiesAtPostcodeUrl("ZZ1 1ZZ")).toBe(
      `${site}/advanced-search/get-results?registeredOfficeAddress=ZZ1%201ZZ&status=active`,
    );
  });
});
