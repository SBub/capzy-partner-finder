"use client";
import { AppLink as Link } from "@/components/AppLink";
import { useState, useTransition, type ReactNode } from "react";
import { TopBar } from "./AppLink";
import type { City, FirmListRow, StatusKey } from "@/lib/queries/firms";
import { CALL_LABEL, SIZE_LABEL, formatDayTime } from "@/lib/queries/format";
import {
  DEFAULT_SORT,
  STATUS_ORDER,
  ariaSort,
  pressSort,
  shownFirms,
  type Sort,
  type SortKey,
} from "./firm-sort";
import { FirmsFilter } from "./FirmsFilter";
import { FirmsToolbar } from "./FirmsToolbar";
import { InfoTip } from "./InfoTip";
import type { SimulationProgress } from "@/lib/learning/group";
import { SimulationControls } from "./SimulationControls";
import { displayName } from "./names";
import { Select, type SelectOption } from "./Select";
import { PILL_TONE, STATUS_DOT, eyebrow, link } from "./ui";
import { pressableRow, useRowPress } from "./useRowPress";

const STATUS_FILTER_LABEL: Record<StatusKey, string> = {
  notes_missing: "Notes missing",
  call_back: "Call back",
  reserved: "Reserved",
  new: "New",
  no_answer: "No answer",
  joined: "Joined",
  not_interested: "Not interested",
  do_not_contact: "Do not contact",
};

const SIZE_OPTIONS: SelectOption[] = [
  { value: "all", label: "All" },
  { value: "solo", label: "Solo" },
  { value: "small_team", label: "Small team" },
  { value: "larger_firm", label: "Larger firm" },
];
const STATUS_OPTIONS: SelectOption[] = [
  { value: "all", label: "All" },
  ...STATUS_ORDER.map((key) => ({ value: key, label: STATUS_FILTER_LABEL[key] })),
];

const th = "px-3 py-2 font-bold";
const td = "px-3 py-0";

/**
 * A column heading that sorts the list when pressed. A first press sorts by the column, a second turns the
 * order round. The arrow and `aria-sort` show which column is sorted and in which direction.
 */
function SortHeader({
  sortKey,
  sort,
  onPress,
  alignRight = false,
  tip,
  children,
}: {
  sortKey: SortKey;
  sort: Sort;
  onPress: (key: SortKey) => void;
  alignRight?: boolean;
  /** The info button of the column, beside the heading and not inside its button. */
  tip?: ReactNode;
  children: ReactNode;
}) {
  const direction = ariaSort(sort, sortKey);
  return (
    <th
      scope="col"
      aria-sort={direction}
      className={`${th} ${alignRight ? "pl-0 text-right" : ""}`}
    >
      <span className="inline-flex items-center gap-1">
        <button
          type="button"
          onClick={() => onPress(sortKey)}
          className={`inline-flex items-center gap-1 rounded font-bold uppercase hover:text-ink max-lg:min-h-11 ${alignRight ? "flex-row-reverse" : ""}`}
        >
          <span>{children}</span>
          <svg
            viewBox="0 0 10 10"
            width="10"
            height="10"
            fill="currentColor"
            aria-hidden="true"
            className={`flex-none ${direction === "none" ? "invisible" : ""} ${direction === "descending" ? "rotate-180" : ""}`}
          >
            <path d="M5 2 9 8H1z" />
          </svg>
        </button>
        {tip}
      </span>
    </th>
  );
}

export function FirmTable({
  rows,
  cities,
  cityKey,
  cityLabel,
  status,
  caption,
  simulation,
}: {
  rows: FirmListRow[];
  cities: City[];
  cityKey: string;
  cityLabel: string;
  /** Given only for a sales lead: the controls for the simulated calls of this list. */
  simulation?: { groupId: string; progress: SimulationProgress; busy: boolean };
  /** Short lines about the search or the group, shown between the toolbar and the table. */
  status?: ReactNode;
  caption?: ReactNode;
}) {
  const [sort, setSort] = useState<Sort>(DEFAULT_SORT);
  const [size, setSize] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  // Another city is on its way: this list stays on screen, dimmed, until the new one is ready.
  const [cityPending, startCityChange] = useTransition();

  const shown = shownFirms(rows, { size, status: statusFilter, sort });
  const press = (key: SortKey) => setSort(pressSort(sort, key));
  // A press anywhere on a row opens the firm. The name stays a real link for the keyboard and screen readers.
  const { pending: firmPending, onRowClick } = useRowPress();

  return (
    <div className="space-y-3">
      <FirmsToolbar
        cities={cities}
        cityKey={cityKey}
        cityLabel={cityLabel}
        startNav={startCityChange}
        smallScreenFilter={
          <FirmsFilter
            key={cityKey}
            cities={cities}
            cityKey={cityKey}
            size={size}
            status={statusFilter}
            sizeOptions={SIZE_OPTIONS}
            statusOptions={STATUS_OPTIONS}
            onSize={setSize}
            onStatus={setStatusFilter}
            shown={shown.length}
            startNav={startCityChange}
          />
        }
        count={
          <p className="sr-only" role="status">
            Showing {shown.length} of {rows.length}
          </p>
        }
      >
        {/* A wide screen keeps the two lists; a small screen has them in the Filter panel. */}
        <div className="hidden lg:contents">
          <Select
            label="Type"
            className="w-28"
            value={size}
            onChange={setSize}
            options={SIZE_OPTIONS}
          />
          <Select
            label="Status"
            className="w-36"
            value={statusFilter}
            onChange={setStatusFilter}
            options={STATUS_OPTIONS}
          />
        </div>
        {simulation ? (
          <SimulationControls
            key={simulation.groupId}
            groupId={simulation.groupId}
            initial={simulation.progress}
            busyElsewhere={simulation.busy}
            names={Object.fromEntries(rows.map((row) => [row.firmId, row.name]))}
          />
        ) : null}
      </FirmsToolbar>

      {status}

      <TopBar pending={cityPending || firmPending} />
      <div
        aria-busy={cityPending}
        className={`relative overflow-x-auto rounded-card border border-line-soft bg-surface transition-opacity ${cityPending ? "opacity-60" : ""}`}
      >
        <table className="w-full table-fixed text-left text-[13px] max-lg:min-w-[806px]">
          <colgroup>
            {/*
              Fixed widths for everything but the firm, which takes what is left. On a wide screen the table never
              scrolls sideways. On a small one the whole table scrolls sideways inside its card, all columns
              together, and its least width leaves the firm 170px: enough to read a name, and the next column shows.
            */}
            <col className="w-11" />
            <col />
            <col className="w-[104px]" />
            <col className="w-[100px]" />
            <col className="w-[104px]" />
            <col className="w-[132px]" />
            <col className="w-[152px]" />
          </colgroup>
          <thead className={`border-b border-line-soft bg-mint ${eyebrow}`}>
            <tr>
              <SortHeader sortKey="order" sort={sort} onPress={press} alignRight>
                # <span className="sr-only">Our order</span>
              </SortHeader>
              <th scope="col" className={th}>
                Firm
              </th>
              <SortHeader
                sortKey="clients"
                sort={sort}
                onPress={press}
                alignRight
                tip={
                  <InfoTip
                    about="Clients"
                    side="right"
                    text="Estimate: active companies registered at this firm's address that are in Capzy's sectors. Not a score."
                  />
                }
              >
                Clients
              </SortHeader>
              <th scope="col" className={th}>
                <span className="inline-flex items-center gap-1">
                  Type
                  <InfoTip
                    about="Type"
                    text="Solo, small team (2 to 15) or larger firm. From the firm's website, or from its directors on Companies House."
                  />
                </span>
              </th>
              <th scope="col" className={th}>
                <span className="inline-flex items-center gap-1">
                  Call
                  <InfoTip
                    about="Call"
                    text="Check against the official do-not-call lists (TPS / CTPS). Not checked yet for any firm."
                  />
                </span>
              </th>
              <SortHeader
                sortKey="status"
                sort={sort}
                onPress={press}
                tip={
                  <InfoTip
                    about="Status"
                    side="right"
                    text="Where this firm is in the sales process. Who reserved it, or the call-back date, is on the firm's page."
                  />
                }
              >
                Status
              </SortHeader>
              <SortHeader
                sortKey="updated"
                sort={sort}
                onPress={press}
                tip={<InfoTip about="Updated" side="right" text="When the status last changed." />}
              >
                Updated
              </SortHeader>
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr
                key={row.firmId}
                onClick={(event) => onRowClick(event, `/firms/${row.firmId}`)}
                className={`h-10 border-b border-stone-100 align-middle last:border-0 max-lg:h-11 ${pressableRow} ${row.notesMissing ? "bg-amber-50 hover:bg-amber-100 active:bg-amber-100" : "bg-surface hover:bg-mint active:bg-mint"}`}
              >
                <td className={`${td} text-right leading-6 text-ink-soft tabular-nums`}>
                  {row.position}
                </td>
                <td className={td}>
                  {/* A small screen shows the whole name, on as many lines as it needs, with the labels under it. */}
                  <div className="flex min-w-0 items-center gap-2 leading-6 max-lg:flex-wrap max-lg:gap-y-1 max-lg:py-2 max-lg:leading-5">
                    <Link href={`/firms/${row.firmId}`} className={`${link} lg:truncate`}>
                      {displayName(row.name)}
                    </Link>
                    {row.possibleDuplicate ? (
                      <span
                        className={`shrink-0 rounded-full border px-1.5 text-[10px] leading-[14px] font-bold whitespace-nowrap ${PILL_TONE.warn}`}
                      >
                        Possible duplicate
                      </span>
                    ) : null}
                    {row.tags.map((tag) => (
                      <span
                        key={tag}
                        className="shrink-0 rounded-full border border-leaf/30 bg-mint px-1.5 text-[10px] leading-[14px] font-bold whitespace-nowrap text-leaf max-lg:shrink max-lg:rounded-lg max-lg:whitespace-normal"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </td>
                <td className={`${td} text-right leading-6 whitespace-nowrap tabular-nums`}>
                  {row.clientsInSectors === null ? (
                    <span className="text-xs text-ink-soft">no estimate</span>
                  ) : (
                    <>
                      <span className="font-semibold">{row.clientsInSectors}</span>{" "}
                      <span className="text-xs text-ink-soft">est.</span>
                    </>
                  )}
                </td>
                <td className={`${td} leading-6 whitespace-nowrap`}>
                  {SIZE_LABEL[row.sizeLabel] ?? row.sizeLabel}
                </td>
                <td className={`${td} leading-6 whitespace-nowrap`}>
                  {CALL_LABEL[row.callLabel] ?? row.callLabel}
                </td>
                <td className={`${td} leading-6 whitespace-nowrap`} title={row.statusText}>
                  <span className="flex h-6 items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={`size-2 shrink-0 rounded-full ${STATUS_DOT[row.statusKey] ?? STATUS_DOT.new}`}
                    />
                    {row.statusShort}
                    {row.statusShort !== row.statusText ? (
                      <span className="sr-only">: {row.statusText}</span>
                    ) : null}
                  </span>
                </td>
                <td className={`${td} leading-6 whitespace-nowrap text-ink-soft tabular-nums`}>
                  {row.statusChangedAt ? formatDayTime(row.statusChangedAt) : ""}
                </td>
              </tr>
            ))}
            {shown.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-10 text-center text-ink-soft">
                  No firm matches these filters.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {caption}
    </div>
  );
}
