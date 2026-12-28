/**
 * The fact keys shared by every part of the app (table `fact`, column `key`).
 * Search writes them, extraction writes the `web.*` ones, the list and firm page read them.
 */
export const FACT = {
  chStatus: "ch.status", // { status: "active", type: "ltd" }
  chSicCodes: "ch.sic_codes", // string[]
  chIncorporatedOn: "ch.incorporated_on", // "YYYY-MM-DD"
  chOfficers: "ch.officers", // { name, role }[]  active only; never home address or date of birth
  chOwners: "ch.owners", // { name, kind }[]  persons with significant control
  sharedOffice: "address.shared_office", // { shared: boolean, companiesAtAddress: number }
  estClients: "estimate.clients", // number, estimate: active trading companies at the firm's address
  estClientsInSectors: "estimate.clients_in_sectors", // { total: number, bySector: Record<SectorId, number> }, estimate
  webUrl: "web.url", // string
  webIsPractice: "web.is_accounting_practice", // boolean, with quote
  webSectors: "web.sectors", // { sector: SectorId, quote: string }[]
  webBody: "web.professional_body", // "ACCA" | "ICAEW" | "AAT" | "CIOT" | "ATT" | other, with quote
  webFinanceOffer: "web.finance_offer", // boolean; false is shown as "no finance offer found on the website"
  webAccountantCount: "web.accountant_count", // number, with quote
  webNationalChain: "web.national_chain", // boolean, with quote
  webPracticeName: "web.practice_name", // string, with quote: the name the practice trades under
  webLenderOrBroker: "web.is_lender_or_broker", // boolean, with quote: the firm itself lends money or is a finance broker
  webPhone: "web.phone", // string, with quote: the office phone number printed on the firm's own website
  webCompanyNumber: "web.company_number", // string, with quote: the company number printed on the firm's own website
  webCompanyNameMatch: "web.company_name_match", // string, with quote: the Companies House name as printed on the firm's own website
  webPostcodeMatch: "web.postcode_match", // string, with quote: the registered postcode as printed on the firm's own website
  webOpeningLine: "web.opening_line", // string, with quote: one sentence to open the call with, written from the quote and from nothing else
  webUnreadSite: "web.unread_site", // string (address), source = the address itself: a site found by web search that looks like the firm's but refuses automated readers, so nothing on it was read or proven
  sizeBasis: "derived.size_basis", // { basis: "website" | "companies_house_directors", count: number }
  callable: "derived.callable", // { via: "map_listing" | "none" }: our own decision at pick time whether a phone number exists; the number itself is never stored
} as const;

export type FactKey = (typeof FACT)[keyof typeof FACT];

/** Capzy's 9 sectors (https://capzy.com/industries, read 27 Dec 2026). */
export const SECTORS = [
  "construction",
  "hospitality",
  "retail",
  "manufacturing",
  "workshops_garages",
  "healthcare",
  "professional_services",
  "transport_logistics",
  "recruitment",
] as const;
export type SectorId = (typeof SECTORS)[number];

export const SECTOR_LABEL: Record<SectorId, string> = {
  construction: "Construction",
  hospitality: "Hospitality",
  retail: "Retail",
  manufacturing: "Manufacturing",
  workshops_garages: "Workshops and garages",
  healthcare: "Healthcare",
  professional_services: "Professional services",
  transport_logistics: "Transport and logistics",
  recruitment: "Recruitment agencies",
};

export type FactRow = {
  id: string;
  firm_id: string;
  key: FactKey;
  status: "found" | "not_found";
  value: unknown;
  is_estimate: boolean;
  source: "companies_house" | "google_places" | "website" | "derived";
  source_url: string | null;
  quote: string | null;
  page_snapshot_id: string | null;
  fetched_at: string;
  superseded_at: string | null;
  removed_at: string | null;
  removed_reason: string | null;
};

/** What the list rules may read of a fact. Its quote and source are not loaded for a whole city. */
export type RuleFact = Pick<FactRow, "key" | "status" | "value">;
