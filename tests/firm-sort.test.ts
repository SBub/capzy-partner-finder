import { describe, expect, it } from "vitest";
import { STATUS_ORDER, compareFirms, shownFirms, type SortKey } from "@/components/firm-sort";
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
const sorted = (rows: Row[], sort: SortKey) =>
  ids(shownFirms(rows, { size: "all", status: "all", sort }));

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
        "clients",
        row("x", 7, { clientsInSectors: 5 }),
        row("y", 2, { clientsInSectors: 5 }),
      ),
    ).toBeGreaterThan(0);
    expect(compareFirms("clients", row("x", 2), row("y", 7))).toBeLessThan(0);
  });

  it("does not change the list it was given", () => {
    const before = ids(rows);
    sorted(rows, "clients");
    expect(ids(rows)).toEqual(before);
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
    expect(ids(shownFirms(rows, { size: "all", status: "all", sort: "order" }))).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  it("filters by type and by status, and by both together", () => {
    expect(ids(shownFirms(rows, { size: "small_team", status: "all", sort: "order" }))).toEqual([
      "b",
      "c",
    ]);
    expect(ids(shownFirms(rows, { size: "all", status: "new", sort: "order" }))).toEqual([
      "a",
      "c",
      "d",
    ]);
    expect(ids(shownFirms(rows, { size: "small_team", status: "new", sort: "order" }))).toEqual([
      "c",
    ]);
    expect(shownFirms(rows, { size: "solo", status: "joined", sort: "order" })).toEqual([]);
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
