import { EXTRACT_SETTINGS } from "./settings";

export type SizeLabel = "solo" | "small_team" | "larger_firm" | "not_confirmed";
/** How the size was decided, so the screen can say it truthfully. */
export type SizeBasis = {
  basis: "website" | "companies_house_directors";
  count: number;
  /** Set when the website count was counted from a list of people and is not printed on the page. */
  estimate?: true;
};
export type SizeDecision = { label: SizeLabel; basis: SizeBasis | null };

function byCount(count: number): SizeLabel {
  if (count === 1) return "solo";
  if (count >= 2 && count <= EXTRACT_SETTINGS.smallTeamMax) return "small_team";
  if (count > EXTRACT_SETTINGS.smallTeamMax) return "larger_firm";
  return "not_confirmed";
}

/**
 * The size of a firm and what it rests on.
 *
 * When the website shows a head count, that decides: 1 is solo (for a firm on Companies House only when
 * it also shows exactly one active director or partner), 2 up to the limit is a small team, more is a
 * larger firm. When the website shows no count and the firm is on Companies House, the number of its
 * active directors or partners decides in the same way. Anything else is not confirmed, and a firm that
 * is not confirmed cannot take a place in the list.
 */
export function decideSize(input: {
  onCompaniesHouse: boolean;
  /** Active directors or partners on Companies House, or null when we have no such fact. */
  activeOfficers: number | null;
  /** Number of accountants the website shows, or null when not found. */
  websiteCount: number | null;
}): SizeDecision {
  const { onCompaniesHouse, activeOfficers, websiteCount } = input;
  const none: SizeDecision = { label: "not_confirmed", basis: null };
  if (websiteCount !== null) {
    if (!Number.isInteger(websiteCount) || websiteCount < 1) return none;
    if (websiteCount === 1 && onCompaniesHouse && activeOfficers !== 1) return none;
    return { label: byCount(websiteCount), basis: { basis: "website", count: websiteCount } };
  }
  if (
    onCompaniesHouse &&
    activeOfficers !== null &&
    Number.isInteger(activeOfficers) &&
    activeOfficers >= 1
  ) {
    return {
      label: byCount(activeOfficers),
      basis: { basis: "companies_house_directors", count: activeOfficers },
    };
  }
  return none;
}

export function sizeLabel(input: Parameters<typeof decideSize>[0]): SizeLabel {
  return decideSize(input).label;
}

/** How many of the saved Companies House officers are directors or partners (a company secretary is not one). */
export function countDirectorsOrPartners(officers: unknown): number | null {
  if (!Array.isArray(officers)) return null;
  return officers.filter((o) => {
    const role =
      typeof o === "object" && o !== null
        ? String((o as { role?: unknown }).role ?? "").toLowerCase()
        : "";
    return !role.startsWith("corporate") && /director|member|partner/.test(role);
  }).length;
}

/** A head count for the screen: an estimated one is never worded like a proven number. */
export function countWords(count: number, isEstimate: boolean): string {
  return isEstimate ? `about ${count} (estimate)` : String(count);
}

/** The short form of the size basis, for a fact row. */
export function sizeBasisWords(basis: SizeBasis): string {
  if (basis.basis === "website") {
    return basis.estimate
      ? `about ${basis.count} counted on its website (estimate)`
      : `${basis.count} shown on its website`;
  }
  return `${basis.count} active ${basis.count === 1 ? "director or partner" : "directors or partners"} on Companies House. Its website shows no head count.`;
}

/** One true sentence about where the size label comes from, for the screen. */
export function sizeBasisSentence(basis: SizeBasis | null): string {
  if (!basis)
    return "Size not confirmed: the website shows no head count and Companies House does not settle it.";
  const n = basis.count;
  if (basis.basis === "website") {
    if (basis.estimate)
      return `Size from the firm's website: about ${n} people (estimate, counted by us from the people it shows).`;
    return n === 1
      ? "Size from the firm's website: it shows one accountant."
      : `Size from the firm's website: it shows ${n} people.`;
  }
  return `Size from Companies House: ${n === 1 ? "one active director or partner" : `${n} active directors or partners`}. The website shows no head count.`;
}
