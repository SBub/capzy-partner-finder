/**
 * Companies House public data API (official, free).
 * Docs: https://developer-specs.company-information.service.gov.uk/
 * Auth: HTTP Basic, the API key as user name and an empty password.
 * Limit: 600 requests per 5 minutes, then HTTP 429 until the window ends.
 */
import { SEARCH_SETTINGS } from "@/lib/search/settings";
import { fetchJson, Pacer } from "./http";

const API = "https://api.company-information.service.gov.uk";
/** The public website, for links a person can open. */
const CH_SITE = "https://find-and-update.company-information.service.gov.uk";

export type ChAddress = {
  address_line_1?: string;
  address_line_2?: string;
  locality?: string;
  postal_code?: string;
  region?: string;
  country?: string;
};
export type ChCompany = {
  company_name: string;
  company_number: string;
  company_status: string;
  company_type: string;
  date_of_creation?: string;
  registered_office_address?: ChAddress;
  sic_codes?: string[];
};
type SearchPage = { hits?: number; items?: ChCompany[] };
// Only the fields we keep are named here. Home address and date of birth are in the answer and are never read.
type OfficerPage = {
  total_results?: number;
  items?: { name?: string; officer_role?: string; resigned_on?: string }[];
};
type PscPage = {
  total_results?: number;
  items?: { name?: string; kind?: string; ceased_on?: string; ceased?: boolean }[];
};
type Profile = {
  company_name?: string;
  company_number?: string;
  company_status?: string;
  type?: string;
  date_of_creation?: string;
  sic_codes?: string[];
  registered_office_address?: ChAddress & { premises?: string };
  accounts?: { last_accounts?: { type?: string } };
};

export type Officer = { name: string; role: string };
export type Owner = { name: string; kind: string };

/** One pace for the whole process, so all Companies House calls share the limit. */
export const chPacer = new Pacer(SEARCH_SETTINGS.chMinGapMs);

export function companiesHouseKey(): string {
  return (process.env.COMPANIES_HOUSE_API_KEY ?? "").trim();
}

async function get<T>(
  path: string,
  params: Record<string, string | number>,
  deadline?: number,
): Promise<T | null> {
  const key = companiesHouseKey();
  if (!key) throw new Error("COMPANIES_HOUSE_API_KEY is empty");
  const query = new URLSearchParams(
    Object.entries(params).map(([k, v]) => [k, String(v)]),
  ).toString();
  const res = await fetchJson<T>(`${API}${path}${query ? `?${query}` : ""}`, {
    headers: {
      Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
      Accept: "application/json",
    },
    pacer: chPacer,
    allow: [404], // 404 = nothing found
    deadline,
    label: `Companies House ${path.replace(/\/[A-Z0-9]{8}(\/|$)/, "/{number}$1")}`,
  });
  return res.data;
}

/**
 * Advanced company search: active companies with one business type code whose registered office
 * address contains `location` (a town name, a postcode district or a full postcode).
 * One code per request on purpose: the result is the same and it does not depend on list syntax.
 */
export async function searchCompanies(
  q: { location: string; sic?: string; start: number; size: number },
  deadline?: number,
): Promise<{ hits: number; items: ChCompany[] }> {
  const params: Record<string, string | number> = {
    location: q.location,
    company_status: "active",
    size: q.size,
    start_index: q.start,
  };
  if (q.sic) params.sic_codes = q.sic;
  const page = await get<SearchPage>("/advanced-search/companies", params, deadline);
  return { hits: page?.hits ?? 0, items: page?.items ?? [] };
}

/** Every active company at a location (all pages). */
export async function allCompaniesAt(location: string, deadline?: number): Promise<ChCompany[]> {
  const size = 5000; // the largest page the API allows
  const out: ChCompany[] = [];
  for (let start = 0; ; start += size) {
    const page = await searchCompanies({ location, start, size }, deadline);
    out.push(...page.items);
    if (page.items.length < size || out.length >= page.hits) return out;
  }
}

/** Active officers: name and role only. Null when Companies House has no officer list. */
export async function activeOfficers(
  companyNumber: string,
  deadline?: number,
): Promise<Officer[] | null> {
  const out: Officer[] = [];
  for (let start = 0; ; start += 100) {
    const page = await get<OfficerPage>(
      `/company/${companyNumber}/officers`,
      { items_per_page: 100, start_index: start },
      deadline,
    );
    if (!page) return start === 0 ? null : out;
    for (const o of page.items ?? [])
      if (o.name && !o.resigned_on) out.push({ name: o.name, role: o.officer_role ?? "officer" });
    if ((page.items?.length ?? 0) < 100 || start + 100 >= (page.total_results ?? 0)) break;
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.role.localeCompare(b.role));
}

/** Current persons with significant control: name and kind only. Null when there is no list. */
export async function activeOwners(
  companyNumber: string,
  deadline?: number,
): Promise<Owner[] | null> {
  const out: Owner[] = [];
  for (let start = 0; ; start += 100) {
    const page = await get<PscPage>(
      `/company/${companyNumber}/persons-with-significant-control`,
      { items_per_page: 100, start_index: start },
      deadline,
    );
    if (!page) return start === 0 ? null : out;
    for (const p of page.items ?? [])
      if (p.name && !p.ceased_on && !p.ceased)
        out.push({ name: p.name, kind: p.kind ?? "unknown" });
    if ((page.items?.length ?? 0) < 100 || start + 100 >= (page.total_results ?? 0)) break;
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The type of the last accounts filed, e.g. "dormant", "micro-entity". Null when none. */
export async function lastAccountsType(
  companyNumber: string,
  deadline?: number,
): Promise<string | null> {
  const profile = await get<Profile>(`/company/${companyNumber}`, {}, deadline);
  return profile?.accounts?.last_accounts?.type ?? null;
}

/** One company by its number, in the same shape as a search result. Null when Companies House has no such number. */
export async function companyByNumber(
  companyNumber: string,
  deadline?: number,
): Promise<ChCompany | null> {
  const p = await get<Profile>(`/company/${companyNumber}`, {}, deadline);
  if (!p?.company_number || !p.company_name) return null;
  const a = p.registered_office_address;
  // The profile may give the house number apart from the street; a search result gives them as one line.
  const line1 =
    a?.premises && !a.address_line_1?.toUpperCase().startsWith(a.premises.toUpperCase())
      ? [a.premises, a.address_line_1].filter(Boolean).join(" ")
      : a?.address_line_1;
  return {
    company_name: p.company_name,
    company_number: p.company_number,
    company_status: p.company_status ?? "unknown",
    company_type: p.type ?? "other",
    date_of_creation: p.date_of_creation,
    sic_codes: p.sic_codes,
    registered_office_address: a ? { ...a, address_line_1: line1 } : undefined,
  };
}

// Links a person can open to see the same record.
export const companyUrl = (n: string) => `${CH_SITE}/company/${n}`;
export const officersUrl = (n: string) => `${CH_SITE}/company/${n}/officers`;
export const ownersUrl = (n: string) => `${CH_SITE}/company/${n}/persons-with-significant-control`;
/** The public advanced search for active companies at a postcode. */
export const companiesAtPostcodeUrl = (postcode: string) =>
  `${CH_SITE}/advanced-search/get-results?registeredOfficeAddress=${encodeURIComponent(postcode)}&status=active`;
