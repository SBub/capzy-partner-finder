import type { FirmListRow, StatusKey } from "@/lib/queries/firms";

/** The filters and the sorting of the Firms list. Pure: the table only shows what these return. */

export type SortKey = "order" | "clients" | "status" | "updated";

/** The order of the statuses, in the Status filter and when the list is sorted by status. */
export const STATUS_ORDER: StatusKey[] = [
  "notes_missing",
  "call_back",
  "reserved",
  "new",
  "no_answer",
  "joined",
  "not_interested",
  "do_not_contact",
];

type SortRow = Pick<
  FirmListRow,
  "notesMissing" | "clientsInSectors" | "statusChangedAt" | "statusKey" | "position"
>;

export function compareFirms(sort: SortKey, a: SortRow, b: SortRow): number {
  // "Notes missing" always stays at the top, whatever the sorting.
  if (a.notesMissing !== b.notesMissing) return a.notesMissing ? -1 : 1;
  if (sort === "clients") {
    if (a.clientsInSectors === null || b.clientsInSectors === null) {
      if (a.clientsInSectors !== b.clientsInSectors) return a.clientsInSectors === null ? 1 : -1;
    } else if (a.clientsInSectors !== b.clientsInSectors) {
      return b.clientsInSectors - a.clientsInSectors;
    }
  }
  if (sort === "updated") {
    // Newest change first; firms nobody has touched come last.
    const diff = (b.statusChangedAt ?? "").localeCompare(a.statusChangedAt ?? "");
    if (diff !== 0) return diff;
  }
  if (sort === "status") {
    const diff = STATUS_ORDER.indexOf(a.statusKey) - STATUS_ORDER.indexOf(b.statusKey);
    if (diff !== 0) return diff;
  }
  return a.position - b.position;
}

/** The rows the table shows: those that pass both filters ("all" lets everything through), in the chosen order. */
export function shownFirms<Row extends SortRow & Pick<FirmListRow, "sizeLabel">>(
  rows: Row[],
  filters: { size: string; status: string; sort: SortKey },
): Row[] {
  return rows
    .filter(
      (row) =>
        (filters.size === "all" || row.sizeLabel === filters.size) &&
        (filters.status === "all" || row.statusKey === filters.status),
    )
    .sort((a, b) => compareFirms(filters.sort, a, b));
}
