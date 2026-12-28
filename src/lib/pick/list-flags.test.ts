import { describe, expect, it } from "vitest";
import { listFlags } from "./index";

const firm = (
  o: {
    company_number?: string | null;
    google_place_id?: string | null;
    website_domain?: string | null;
  } = {},
) => ({
  company_number: null,
  google_place_id: null,
  website_domain: null,
  ...o,
});
const NOBODY = { isExistingPartner: false, isDoNotContact: false };

describe("is the firm on the 'do not contact' list?", () => {
  const blocked = [
    { company_number: "TEST0001", google_place_id: null, website_domain: null },
    { company_number: null, google_place_id: "TESTPLACE-2", website_domain: null },
    { company_number: null, google_place_id: null, website_domain: "blocked.example" },
  ];
  const flags = listFlags([], blocked);

  it("yes by its company number, by its map listing, or by its website: any one is enough", () => {
    expect(flags(firm({ company_number: "TEST0001" })).isDoNotContact).toBe(true);
    expect(flags(firm({ google_place_id: "TESTPLACE-2" })).isDoNotContact).toBe(true);
    expect(flags(firm({ website_domain: "blocked.example" })).isDoNotContact).toBe(true);
    expect(
      flags(
        firm({
          company_number: "TEST9999",
          google_place_id: "TESTPLACE-2",
          website_domain: "other.example",
        }),
      ).isDoNotContact,
    ).toBe(true);
  });

  it("no for a firm that shares nothing with the list", () => {
    expect(
      flags(
        firm({
          company_number: "TEST9999",
          google_place_id: "TESTPLACE-9",
          website_domain: "other.example",
        }),
      ),
    ).toEqual(NOBODY);
  });

  it("an empty field never matches an empty field: a firm we know nothing about is not blocked", () => {
    expect(flags(firm())).toEqual(NOBODY);
    expect(
      listFlags(
        [{ company_number: null, website_domain: null }],
        [{ company_number: null, google_place_id: null, website_domain: null }],
      )(firm()),
    ).toEqual(NOBODY);
    expect(
      listFlags(
        [{ company_number: "", website_domain: "" }],
        [{ company_number: "", google_place_id: "", website_domain: "" }],
      )(firm({ company_number: "", google_place_id: "", website_domain: "" })),
    ).toEqual(NOBODY);
  });

  it("being blocked does not make a firm a partner", () => {
    expect(flags(firm({ company_number: "TEST0001" })).isExistingPartner).toBe(false);
  });
});

describe("is the firm one of Capzy's partners already?", () => {
  const flags = listFlags(
    [
      { company_number: "TEST0005", website_domain: null },
      { company_number: null, website_domain: "Partner.Example" },
    ],
    [],
  );

  it("yes by company number or by website, whatever the case the website was typed in", () => {
    expect(flags(firm({ company_number: "TEST0005" })).isExistingPartner).toBe(true);
    expect(flags(firm({ website_domain: "partner.example" })).isExistingPartner).toBe(true);
    expect(flags(firm({ website_domain: "PARTNER.example" })).isExistingPartner).toBe(true);
  });

  it("no otherwise, and a partner is not blocked", () => {
    expect(flags(firm({ company_number: "TEST0006", website_domain: "other.example" }))).toEqual(
      NOBODY,
    );
    expect(flags(firm({ company_number: "TEST0005" })).isDoNotContact).toBe(false);
  });
});
