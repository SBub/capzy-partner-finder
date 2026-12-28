import { SIZE_LABEL } from "@/lib/queries/format";
import { displayName } from "./names";

/** A firm that passed every check but has no phone number (the shape `numberNeeded` returns). */
export type NumberNeededFirm = {
  firmId: string;
  name: string;
  estimate: { total: number } | null;
  sizeLabel: string;
  reason: string;
};

export type NumberNeededRow = {
  firmId: string;
  name: string;
  clients: number | null;
  type: string;
  searchUrl: string;
};

/** A plain web search for the firm's phone number. Opened by a person; nothing is fetched by us. */
export function phoneSearchUrl(name: string, place?: string | null): string {
  return `https://www.google.com/search?q=${encodeURIComponent([name, place, "phone"].filter(Boolean).join(" "))}`;
}

/** The rows of the "Number needed" section, in the order given. No rows means the section is not shown. */
export function numberNeededRows(firms: NumberNeededFirm[], cityLabel: string): NumberNeededRow[] {
  return firms.map((firm) => ({
    firmId: firm.firmId,
    name: displayName(firm.name),
    clients: firm.estimate ? firm.estimate.total : null,
    type: SIZE_LABEL[firm.sizeLabel] ?? firm.sizeLabel,
    searchUrl: phoneSearchUrl(firm.name, cityLabel),
  }));
}
