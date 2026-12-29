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

export type SortDirection = "ascending" | "descending";
export type Sort = { key: SortKey; direction: SortDirection };

/**
 * Each sorting belongs to one column heading of the table, and starts in the direction it always had:
 * our order from 1, the most clients first, the statuses in the order of the Status filter, the newest change first.
 */
export const SORT_COLUMNS: Record<SortKey, { column: string; first: SortDirection }> = {
  order: { column: "#", first: "ascending" },
  clients: { column: "Clients", first: "descending" },
  status: { column: "Status", first: "ascending" },
  updated: { column: "Updated", first: "descending" },
};

export const DEFAULT_SORT: Sort = { key: "order", direction: SORT_COLUMNS.order.first };

/** A press on a column heading: another column starts in its own first direction, the same column turns round. */
export function pressSort(current: Sort, pressed: SortKey): Sort {
  if (current.key !== pressed) return { key: pressed, direction: SORT_COLUMNS[pressed].first };
  return {
    key: pressed,
    direction: current.direction === "ascending" ? "descending" : "ascending",
  };
}

/** The `aria-sort` of a column heading. */
export function ariaSort(current: Sort, key: SortKey): SortDirection | "none" {
  return current.key === key ? current.direction : "none";
}

export function compareFirms(sort: Sort, a: SortRow, b: SortRow): number {
  // "Notes missing" always stays at the top, whatever the sorting.
  if (a.notesMissing !== b.notesMissing) return a.notesMissing ? -1 : 1;
  // Turned round, a column runs the other way. What has no value stays last, and ties stay in our order.
  const turn = sort.direction === SORT_COLUMNS[sort.key].first ? 1 : -1;
  if (sort.key === "clients") {
    if (a.clientsInSectors === null || b.clientsInSectors === null) {
      if (a.clientsInSectors !== b.clientsInSectors) return a.clientsInSectors === null ? 1 : -1;
    } else if (a.clientsInSectors !== b.clientsInSectors) {
      return turn * (b.clientsInSectors - a.clientsInSectors);
    }
  }
  if (sort.key === "updated") {
    // Newest change first; firms nobody has touched come last.
    if (!a.statusChangedAt || !b.statusChangedAt) {
      if (Boolean(a.statusChangedAt) !== Boolean(b.statusChangedAt))
        return a.statusChangedAt ? -1 : 1;
    } else {
      const diff = b.statusChangedAt.localeCompare(a.statusChangedAt);
      if (diff !== 0) return turn * diff;
    }
  }
  if (sort.key === "status") {
    const diff = STATUS_ORDER.indexOf(a.statusKey) - STATUS_ORDER.indexOf(b.statusKey);
    if (diff !== 0) return turn * diff;
  }
  if (sort.key === "order") return turn * (a.position - b.position);
  return a.position - b.position;
}

/** How many of the two filters are on: what the "Filter" button of a small screen counts. The city is not a filter. */
export function activeFilters(filters: { size: string; status: string }): number {
  return (filters.size === "all" ? 0 : 1) + (filters.status === "all" ? 0 : 1);
}

/** The rows the table shows: those that pass both filters ("all" lets everything through), in the chosen order. */
export function shownFirms<Row extends SortRow & Pick<FirmListRow, "sizeLabel">>(
  rows: Row[],
  filters: { size: string; status: string; sort: Sort },
): Row[] {
  return rows
    .filter(
      (row) =>
        (filters.size === "all" || row.sizeLabel === filters.size) &&
        (filters.status === "all" || row.statusKey === filters.status),
    )
    .sort((a, b) => compareFirms(filters.sort, a, b));
}
