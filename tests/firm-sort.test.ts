import { describe, expect, it } from "vitest";
import {
  DEFAULT_SORT,
  SORT_COLUMNS,
  STATUS_ORDER,
  activeFilters,
  ariaSort,
  compareFirms,
  pressSort,
  shownFirms,
  type Sort,
  type SortKey,
} from "@/components/firm-sort";
import { STATUS_DOT, STATUS_TONE, PILL_TONE } from "@/components/ui";
import type { FirmListRow } from "@/lib/queries/firms";

type Row = Pick<
  FirmListRow,
  | "firmId"
  | "notesMissing"
  | "clientsInSectors"
  | "statusChangedAt"
  | "statusKey"
  | "position"
  | "sizeLabel"
>;
const row = (firmId: string, position: number, more: Partial<Row> = {}): Row => ({
  firmId,
  position,
  notesMissing: false,
  clientsInSectors: null,
  statusChangedAt: null,
  statusKey: "new",
  sizeLabel: "solo",
  ...more,
});
const ids = (rows: Row[]) => rows.map((r) => r.firmId);
/** The sorting a first press on that column heading gives. */
const first = (key: SortKey): Sort => ({ key, direction: SORT_COLUMNS[key].first });
const turned = (key: SortKey): Sort => pressSort(first(key), key);
const sorted = (rows: Row[], sort: SortKey | Sort) =>
  ids(
    shownFirms(rows, {
      size: "all",
      status: "all",
      sort: typeof sort === "string" ? first(sort) : sort,
    }),
  );

describe("sorting the Firms list", () => {
  const rows = [
    row("c", 3, {
      clientsInSectors: 40,
      statusKey: "joined",
      statusChangedAt: "2030-01-03T10:00:00Z",
    }),
    row("a", 1, { clientsInSectors: null }),
    row("d", 4, {
      clientsInSectors: 90,
      statusKey: "call_back",
      statusChangedAt: "2030-01-05T10:00:00Z",
    }),
    row("b", 2, {
      clientsInSectors: 40,
      statusKey: "no_answer",
      statusChangedAt: "2030-01-04T10:00:00Z",
    }),
  ];

  it("keeps our order by default", () => {
    expect(sorted(rows, "order")).toEqual(["a", "b", "c", "d"]);
  });

  it("sorts by estimated clients, largest first, ties in our order, firms with no estimate last", () => {
    expect(sorted(rows, "clients")).toEqual(["d", "b", "c", "a"]);
  });

  it("sorts by status in the order of the status filter", () => {
    expect(sorted(rows, "status")).toEqual(["d", "a", "b", "c"]);
  });

  it("sorts by last change, newest first, untouched firms last", () => {
    expect(sorted(rows, "updated")).toEqual(["d", "b", "c", "a"]);
  });

  it("keeps a firm with notes missing at the top, whatever the sorting", () => {
    const withMissing = [...rows, row("e", 5, { notesMissing: true, statusKey: "notes_missing" })];
    for (const sort of ["order", "clients", "status", "updated"] as const)
      expect(sorted(withMissing, sort)[0]).toBe("e");
  });

  it("is a stable comparison: equal rows fall back to their place", () => {
    expect(
      compareFirms(
        first("clients"),
        row("x", 7, { clientsInSectors: 5 }),
        row("y", 2, { clientsInSectors: 5 }),
      ),
    ).toBeGreaterThan(0);
    expect(compareFirms(first("clients"), row("x", 2), row("y", 7))).toBeLessThan(0);
  });

  it("does not change the list it was given", () => {
    const before = ids(rows);
    sorted(rows, "clients");
    expect(ids(rows)).toEqual(before);
  });

  it("turned round: each column runs the other way, firms with no value stay last, ties stay in our order", () => {
    expect(sorted(rows, turned("order"))).toEqual(["d", "c", "b", "a"]);
    expect(sorted(rows, turned("clients"))).toEqual(["b", "c", "d", "a"]);
    expect(sorted(rows, turned("status"))).toEqual(["c", "b", "a", "d"]);
    expect(sorted(rows, turned("updated"))).toEqual(["c", "b", "d", "a"]);
  });

  it("keeps a firm with notes missing at the top when a column is turned round", () => {
    const withMissing = [...rows, row("e", 5, { notesMissing: true, statusKey: "notes_missing" })];
    for (const key of ["order", "clients", "status", "updated"] as const)
      expect(sorted(withMissing, turned(key))[0]).toBe("e");
  });
});

describe("sorting by a press on a column heading", () => {
  it("gives every sorting of the old Sort list one column heading", () => {
    expect(SORT_COLUMNS).toEqual({
      order: { column: "#", first: "ascending" },
      clients: { column: "Clients", first: "descending" },
      status: { column: "Status", first: "ascending" },
      updated: { column: "Updated", first: "descending" },
    });
  });

  it("starts in our order", () => {
    expect(DEFAULT_SORT).toEqual({ key: "order", direction: "ascending" });
  });

  it("another column starts in its own first direction", () => {
    expect(pressSort(DEFAULT_SORT, "clients")).toEqual({ key: "clients", direction: "descending" });
    expect(pressSort(turned("clients"), "status")).toEqual({
      key: "status",
      direction: "ascending",
    });
    expect(pressSort(turned("status"), "order")).toEqual(DEFAULT_SORT);
  });

  it("the same column turns round, and back", () => {
    expect(pressSort(first("updated"), "updated")).toEqual({
      key: "updated",
      direction: "ascending",
    });
    expect(pressSort(turned("updated"), "updated")).toEqual(first("updated"));
  });

  it("tells a screen reader which column is sorted, and how", () => {
    expect(ariaSort(first("clients"), "clients")).toBe("descending");
    expect(ariaSort(turned("clients"), "clients")).toBe("ascending");
    expect(ariaSort(first("clients"), "status")).toBe("none");
  });
});

describe("filtering the Firms list", () => {
  const rows = [
    row("a", 1, { sizeLabel: "solo", statusKey: "new" }),
    row("b", 2, { sizeLabel: "small_team", statusKey: "joined" }),
    row("c", 3, { sizeLabel: "small_team", statusKey: "new" }),
    row("d", 4, { sizeLabel: "larger_firm", statusKey: "new" }),
  ];

  it("shows everything with both filters on All", () => {
    expect(ids(shownFirms(rows, { size: "all", status: "all", sort: DEFAULT_SORT }))).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  it("filters by type and by status, and by both together", () => {
    expect(
      ids(shownFirms(rows, { size: "small_team", status: "all", sort: DEFAULT_SORT })),
    ).toEqual(["b", "c"]);
    expect(ids(shownFirms(rows, { size: "all", status: "new", sort: DEFAULT_SORT }))).toEqual([
      "a",
      "c",
      "d",
    ]);
    expect(
      ids(shownFirms(rows, { size: "small_team", status: "new", sort: DEFAULT_SORT })),
    ).toEqual(["c"]);
    expect(shownFirms(rows, { size: "solo", status: "joined", sort: DEFAULT_SORT })).toEqual([]);
  });
});

describe("counting the filters that are on", () => {
  it("counts the type and the status, each once, and nothing when both are on All", () => {
    expect(activeFilters({ size: "all", status: "all" })).toBe(0);
    expect(activeFilters({ size: "solo", status: "all" })).toBe(1);
    expect(activeFilters({ size: "all", status: "joined" })).toBe(1);
    expect(activeFilters({ size: "small_team", status: "new" })).toBe(2);
  });
});

describe("every status has its place, its colour and its dot", () => {
  it("lists each status once in the order, with a dot and a known pill colour", () => {
    expect(new Set(STATUS_ORDER).size).toBe(STATUS_ORDER.length);
    for (const key of STATUS_ORDER) {
      expect(STATUS_DOT[key], key).toBeTruthy();
      expect(PILL_TONE[STATUS_TONE[key]], key).toBeTruthy();
    }
    expect(Object.keys(STATUS_DOT).sort()).toEqual([...STATUS_ORDER].sort());
    expect(Object.keys(STATUS_TONE).sort()).toEqual([...STATUS_ORDER].sort());
  });
});
