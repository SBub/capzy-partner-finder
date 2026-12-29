"use client";
import { AppLink as Link } from "@/components/AppLink";
import { useState } from "react";
import { TopBar } from "./AppLink";
import { InfoTip } from "./InfoTip";
import { numberNeededRows, type NumberNeededFirm } from "./number-needed";
import { link } from "./ui";
import { pressableRow, useRowPress } from "./useRowPress";

const th =
  "px-3 py-2 max-sm:px-2 text-left text-[11px] font-bold uppercase tracking-[0.08em] text-ink-soft";
const td = "px-3 py-2 align-top max-sm:px-2";

/** Firms that passed every check but have no phone number. Secondary to the list, closed until opened. */
export function NumberNeeded({
  firms,
  cityLabel,
}: {
  firms: NumberNeededFirm[];
  cityLabel: string;
}) {
  const rows = numberNeededRows(firms, cityLabel);
  const [open, setOpen] = useState(false);
  // A press anywhere on a row opens the firm, except on its "Search the web" link.
  const { pending, onRowClick } = useRowPress();
  if (rows.length === 0) return null;
  return (
    <section aria-label="Number needed" className="mt-6 text-sm">
      <TopBar pending={pending} />
      {/* A button, not <details>: the info button sits beside it, and a button may not live inside a summary. */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="number-needed-rows"
          onClick={() => setOpen(!open)}
          className="inline-flex items-center gap-1.5 rounded-md font-display text-sm font-semibold text-ink-soft hover:text-ink"
        >
          <span
            aria-hidden="true"
            className={`text-[10px] transition-transform ${open ? "rotate-90" : ""}`}
          >
            &#9654;
          </span>
          Number needed
          <span className="rounded-full bg-stone-100 px-1.5 py-px text-xs font-bold tabular-nums">
            {rows.length}
          </span>
        </button>
        <InfoTip
          about="number needed"
          text="These firms passed every check but we found no phone number on their website or Google Maps listing. Find a number to call them."
        />
      </div>
      <div id="number-needed-rows" hidden={!open}>
        <div className="relative mt-2 overflow-x-auto rounded-card border border-line-soft bg-surface">
          <table className="w-full border-collapse">
            <thead>
              <tr className="border-b border-line-soft">
                <th scope="col" className={th}>
                  Firm
                </th>
                <th scope="col" className={`${th} text-right`}>
                  Clients est.
                </th>
                <th scope="col" className={th}>
                  Type
                </th>
                <th scope="col" className={th}>
                  <span className="sr-only">Find a number</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {rows.map((row) => (
                <tr
                  key={row.firmId}
                  onClick={(event) => onRowClick(event, `/firms/${row.firmId}`)}
                  className={`${pressableRow} hover:bg-mint active:bg-mint`}
                >
                  <td className={td}>
                    <Link href={`/firms/${row.firmId}`} className={link}>
                      {row.name}
                    </Link>
                  </td>
                  <td className={`${td} text-right tabular-nums`}>
                    {row.clients ?? <span className="text-ink-soft">no estimate</span>}
                  </td>
                  <td className={`${td} sm:whitespace-nowrap`}>{row.type}</td>
                  <td className={`${td} sm:whitespace-nowrap`}>
                    <a
                      href={row.searchUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={link}
                    >
                      Search the web<span className="sr-only"> for {row.name}</span>
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
