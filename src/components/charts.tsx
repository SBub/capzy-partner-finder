import type { ReactNode } from "react";

/**
 * Plain bars for the Results page: no chart library. Everything compared across groups is a RATE on one
 * 0 to 100% scale, with the count written beside it, so a bar of one group can be read against another.
 * Colour is never the only signal: every bar has its name on the left and its numbers on the right, and
 * every chart has a table for screen readers.
 */
/**
 * The colour of a script version: ONE solid colour per version, the same in every chart and legend on the page.
 * It follows the version number, not which version is newest, so a version keeps its colour when another is added.
 */
const VERSION_COLORS = ["#4f7fd6", "#1f8a5b", "#7a5cc0"];
export const versionColor = (version: number) =>
  VERSION_COLORS[
    (((version - 1) % VERSION_COLORS.length) + VERSION_COLORS.length) % VERSION_COLORS.length
  ];
/** One series, nothing to tell apart: a calm neutral. */
export const PLAIN_COLOR = "#5c6f68";

export const percent = (count: number, total: number) =>
  total > 0 ? Math.round((count / total) * 100) : 0;

export type RateRow = {
  key: string;
  label: ReactNode;
  /** Plain words for the label, for the table and the hover text. */
  name: string;
  count: number;
  total: number;
  color: string;
  /** Too few calls behind this row to trust its rate: these words follow the numbers. The bar is drawn as usual. */
  tooFew?: string;
  /** A short text tag after the numbers. */
  tag?: ReactNode;
};

/** A legend for charts that compare script versions. */
export function VersionLegend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul aria-hidden="true" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-soft">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-[3px]" style={{ background: item.color }} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * ONE row geometry for every chart on the page, defined here and nowhere else: the label column, the track and
 * the value column have the same widths in every chart, so the 0, 50 and 100% lines sit at the same place down
 * the whole page. Every row is 28px high with a 14px bar; rows follow each other without extra gaps.
 *
 * Below 768px the three columns do not fit. There a row is three lines: the label, its numbers, and the bar
 * across the whole width, so the scale is still the same in every chart.
 */
const GRID = "items-center gap-x-3 md:grid md:grid-cols-[16rem_minmax(0,1fr)_15rem]";
const SMALL_ROW = "max-md:flex max-md:flex-col max-md:pt-2";
const ROW = "h-7";
const BAR = "h-3.5";

/** The heading of a group of rows inside a chart: one row high, like the bars under it. `strong` marks the headline group. */
export function RateHeading({
  children,
  strong = false,
}: {
  children: ReactNode;
  strong?: boolean;
}) {
  return (
    <h3
      className={`flex ${ROW} items-center text-[13px] ${strong ? "font-bold text-ink" : "font-semibold text-ink-soft"}`}
    >
      {children}
    </h3>
  );
}

/** The faint 0, 50, 100% lines behind a bar: they run the full height of the row, so they join up from row to row. */
function Track({ children }: { children?: ReactNode }) {
  return (
    <div className={`relative flex ${ROW} items-center`}>
      {[0, 50, 100].map((at) => (
        <span
          key={at}
          className="absolute inset-y-0 w-px bg-line-soft"
          style={{ left: `${at}%` }}
        />
      ))}
      {children}
    </div>
  );
}

/** The scale under a group of bars. */
export function RateAxis() {
  return (
    <div aria-hidden="true" className={`${GRID} text-[11px] text-ink-faint tabular-nums`}>
      <span />
      <div className="relative h-4">
        <span className="absolute left-0">0%</span>
        <span className="absolute left-1/2 -translate-x-1/2">50%</span>
        <span className="absolute right-0">100%</span>
      </div>
      <span />
    </div>
  );
}

/** Thin horizontal bars, each a share of its own total on the common 0 to 100% scale. */
export function RateBars({
  caption,
  rows,
  unit,
}: {
  caption: string;
  rows: RateRow[];
  unit: string;
}) {
  return (
    <div>
      <div aria-hidden="true" className={`${GRID} text-[13px]`}>
        {rows.map((row) => (
          <div key={row.key} className={`${SMALL_ROW} md:contents`}>
            <div
              className={`flex ${ROW} min-w-0 items-center text-ink max-md:h-auto`}
              title={row.name}
            >
              <span className="md:truncate">{row.label}</span>
            </div>
            <div
              className="max-md:order-last"
              title={`${row.name}: ${row.count} of ${row.total} ${unit}`}
            >
              <Track>
                {row.count === 0 ? null : (
                  // Always the series' one solid colour. Too few calls is said in words beside the numbers, never by a tint.
                  <span
                    className={`relative ${BAR} min-w-0.5 rounded-r`}
                    style={{ width: `${(row.count / row.total) * 100}%`, background: row.color }}
                  />
                )}
              </Track>
            </div>
            <div
              className={`flex ${ROW} min-w-0 items-center text-xs whitespace-nowrap text-ink-soft tabular-nums max-md:h-auto`}
            >
              <span className="truncate">
                <span className="font-semibold text-ink">{percent(row.count, row.total)}%</span> ·{" "}
                {row.count} of {row.total}
                {row.tooFew ? <> · {row.tooFew}</> : null}
                {row.tag ? <> {row.tag}</> : null}
              </span>
            </div>
          </div>
        ))}
      </div>
      {/* Inside a hidden box: a table on its own cannot be made 1px wide, and would widen the page on a phone. */}
      <div className="sr-only">
        <table>
          <caption>{caption}</caption>
          <thead>
            <tr>
              <td />
              <th scope="col">Share</th>
              <th scope="col">Count</th>
              <th scope="col">Of {unit}</th>
              <th scope="col">Note</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <th scope="row">{row.name}</th>
                <td>{percent(row.count, row.total)}%</td>
                <td>{row.count}</td>
                <td>{row.total}</td>
                <td>{row.tooFew ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
