/** Client estimate and the shared-office rule. Pure: no database, no network. */
import { SECTORS, type SectorId } from "@/lib/facts";
import { sectorsOfCompany } from "@/lib/sources/sic-sectors";
import { normaliseName } from "./address";
import { SEARCH_SETTINGS } from "./settings";

export type CompanyAtAddress = { number: string; name: string; sicCodes: string[] };
/** Names of the active directors, partners and owners of a company. */
export type People = string[];

export type ClientEstimate =
  | {
      shared: true;
      companiesAtAddress: number;
      otherAccountingFirms: number;
      reason: "other_accounting_firms" | "too_many_companies";
    }
  | {
      shared: false;
      companiesAtAddress: number;
      otherAccountingFirms: number;
      /** Companies counted as probable clients. */
      clients: CompanyAtAddress[];
      total: number;
      inSectors: { total: number; bySector: Record<SectorId, number> };
    };

const isAccounting = (c: CompanyAtAddress) =>
  c.sicCodes.some((s) => (SEARCH_SETTINGS.accountingSic as readonly string[]).includes(s));
const saysDormant = (c: CompanyAtAddress) => c.sicCodes.includes(SEARCH_SETTINGS.dormantSic);

/** Two firms are linked when they share a director, partner or owner, or one owns the other. */
export function related(
  a: { name: string; people: People },
  b: { name: string; people: People },
): boolean {
  const names = new Set([...a.people, a.name].map(normaliseName).filter(Boolean));
  return [...b.people, b.name].map(normaliseName).some((n) => n && names.has(n));
}

/**
 * @param firm        the accounting firm
 * @param others      every OTHER active company registered at the same full address
 * @param peopleOf    directors and owners of the other accounting firms we know (by company number)
 * @param dormant     company numbers whose last accounts are of type "dormant" (when checked)
 */
export function estimateClients(
  firm: { number: string; name: string; people: People },
  others: CompanyAtAddress[],
  peopleOf: Map<string, People> = new Map(),
  dormant: Set<string> = new Set(),
  settings: {
    maxOtherAccountingFirms: number;
    maxCompaniesAtAddress: number;
  } = SEARCH_SETTINGS.sharedOffice,
): ClientEstimate {
  others = others.filter((c) => c.number !== firm.number);
  const accounting = others.filter(isAccounting);
  // An accounting firm we know nothing about is treated as a stranger: better no estimate than a wrong one.
  const strangers = accounting.filter(
    (c) => !related(firm, { name: c.name, people: peopleOf.get(c.number) ?? [] }),
  );
  const base = { companiesAtAddress: others.length, otherAccountingFirms: strangers.length };
  if (strangers.length > settings.maxOtherAccountingFirms)
    return { shared: true, ...base, reason: "other_accounting_firms" };
  if (others.length > settings.maxCompaniesAtAddress)
    return { shared: true, ...base, reason: "too_many_companies" };

  const clients = others.filter(
    (c) => !isAccounting(c) && !saysDormant(c) && !dormant.has(c.number),
  );
  const bySector = Object.fromEntries(SECTORS.map((s) => [s, 0])) as Record<SectorId, number>;
  let inAny = 0;
  for (const c of clients) {
    const sectors = sectorsOfCompany(c.sicCodes);
    if (sectors.length) inAny++;
    for (const s of sectors) bySector[s]++;
  }
  return {
    shared: false,
    ...base,
    clients,
    total: clients.length,
    inSectors: { total: inAny, bySector },
  };
}
