import type { SectorId } from "@/lib/facts";

/**
 * UK business type codes (SIC 2007, five digits) mapped to Capzy's 9 sectors.
 *
 * How the ranges were chosen: each sector takes the whole SIC section or division that names the same
 * trade, read from the official list (https://resources.companieshouse.gov.uk/sic/). Where one division
 * mixes two sectors (motor trade: selling cars is retail, repairing them is a garage) it is split by code.
 * Codes with no clear sector (wholesale, farming, property, finance, IT, holding and dormant companies)
 * are left out on purpose: a company there is still a client, but not counted "in Capzy's sectors".
 * The first matching row wins, so narrow rows come before wide ones.
 */
export const SIC_SECTOR_RANGES: { from: number; to: number; sector: SectorId; what: string }[] = [
  { from: 10000, to: 32999, sector: "manufacturing", what: "Section C: manufacturing" },
  {
    from: 33000,
    to: 33999,
    sector: "workshops_garages",
    what: "Repair and installation of machinery",
  },
  {
    from: 41000,
    to: 43999,
    sector: "construction",
    what: "Section F: building, civil engineering, trades",
  },
  {
    from: 45200,
    to: 45200,
    sector: "workshops_garages",
    what: "Maintenance and repair of motor vehicles",
  },
  { from: 45400, to: 45400, sector: "workshops_garages", what: "Sale and repair of motorcycles" },
  { from: 45000, to: 45999, sector: "retail", what: "Sale of motor vehicles and parts" },
  { from: 47000, to: 47999, sector: "retail", what: "Division 47: retail trade" },
  {
    from: 49000,
    to: 53999,
    sector: "transport_logistics",
    what: "Section H: transport, storage, post and couriers",
  },
  {
    from: 55000,
    to: 56999,
    sector: "hospitality",
    what: "Section I: accommodation, food and drink",
  },
  {
    from: 69000,
    to: 74999,
    sector: "professional_services",
    what: "Section M: legal, consulting, architecture, design",
  },
  { from: 75000, to: 75000, sector: "healthcare", what: "Veterinary practices" },
  { from: 78000, to: 78999, sector: "recruitment", what: "Division 78: employment agencies" },
  { from: 86000, to: 87999, sector: "healthcare", what: "Health and residential care" },
  {
    from: 95000,
    to: 95999,
    sector: "workshops_garages",
    what: "Repair of computers and household goods",
  },
];

export function sectorOfSic(code: string): SectorId | null {
  const n = Number(code);
  if (!/^\d{4,5}$/.test(code.trim()) || !Number.isFinite(n)) return null;
  return SIC_SECTOR_RANGES.find((r) => n >= r.from && n <= r.to)?.sector ?? null;
}

/** The sectors of one company. A company with two codes in one sector counts once. */
export function sectorsOfCompany(sicCodes: string[] | undefined | null): SectorId[] {
  const found = new Set<SectorId>();
  for (const code of sicCodes ?? []) {
    const s = sectorOfSic(code);
    if (s) found.add(s);
  }
  return [...found];
}
