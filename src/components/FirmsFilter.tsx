"use client";
import { useRouter } from "next/navigation";
import { useId, useRef, type ReactNode, type TransitionStartFunction } from "react";
import type { City } from "@/lib/queries/firms";
import { activeFilters } from "./firm-sort";
import type { SelectOption } from "./Select";
import { btn, btnPrimary, buttonClass, h2, label } from "./ui";

/** One group of choices in the panel: every choice is a pill as tall as a finger, the chosen one is tinted. */
function Choices({
  legend,
  name,
  options,
  value,
  onChange,
}: {
  legend: string;
  name: string;
  options: SelectOption[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className={label}>{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <label
            key={option.value}
            className="inline-flex min-h-11 max-w-full cursor-pointer items-center rounded-full border border-line-strong bg-surface px-4 text-sm font-semibold text-ink has-checked:border-leaf has-checked:bg-mint has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-leaf"
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The filters of the Firms list on a small screen: one "Filter" button that opens a panel over the whole
 * screen with the city, the type and the status. A choice of type or status changes the list at once, behind
 * the panel; the button at the bottom says how many firms are left and closes the panel. Choosing another
 * saved city closes the panel and shows that city, as picking it in the City box does on a wide screen.
 * The panel lists the saved cities only: a search for a new city is started from the City box.
 */
export function FirmsFilter({
  cities,
  cityKey,
  size,
  status,
  sizeOptions,
  statusOptions,
  onSize,
  onStatus,
  shown,
  startNav,
}: {
  cities: City[];
  cityKey: string;
  size: string;
  status: string;
  sizeOptions: SelectOption[];
  statusOptions: SelectOption[];
  onSize: (value: string) => void;
  onStatus: (value: string) => void;
  /** How many firms pass the filters now. */
  shown: number;
  /** The list's own transition, so the list shows that another city is on its way. */
  startNav: TransitionStartFunction;
}) {
  const id = useId();
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const active = activeFilters({ size, status });

  function pickCity(key: string) {
    dialog.current?.close();
    if (key !== cityKey) startNav(() => router.push(`/?city=${encodeURIComponent(key)}`));
  }

  let badge: ReactNode = null;
  if (active > 0)
    badge = (
      <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-lime px-1.5 text-xs leading-5 font-bold text-ink">
        {active}
        <span className="sr-only"> {active === 1 ? "filter is" : "filters are"} on</span>
      </span>
    );

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
        className={`${btn} lg:hidden`}
      >
        Filter
        {badge}
      </button>
      {/*
        A modal dialog: the browser keeps the focus inside it, closes it with Escape and gives the focus back to
        the button. It is pinned to the four edges of the window, not sized in viewport units: those can be
        wider than what a phone shows, and the panel must never be wider than the screen.
      */}
      <dialog
        ref={dialog}
        aria-labelledby={`${id}-title`}
        className="fixed inset-0 m-0 h-auto max-h-none w-auto max-w-none flex-col overflow-hidden bg-page p-0 text-ink open:flex"
      >
        <div className="flex flex-none items-center justify-between border-b border-line-soft bg-surface py-1.5 pr-2 pl-4">
          <h2 id={`${id}-title`} className={h2}>
            Filter
          </h2>
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            className="inline-flex size-11 items-center justify-center rounded-full text-ink hover:bg-mint"
          >
            <span className="sr-only">Close</span>
            <svg
              viewBox="0 0 20 20"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M5 5l10 10M15 5 5 15" />
            </svg>
          </button>
        </div>
        <div className="min-h-0 min-w-0 flex-1 space-y-6 overflow-x-hidden overflow-y-auto p-4">
          <Choices
            legend="City"
            name={`${id}-city`}
            options={cities.map((city) => ({ value: city.cityKey, label: city.cityLabel }))}
            value={cityKey}
            onChange={pickCity}
          />
          <Choices
            legend="Type"
            name={`${id}-type`}
            options={sizeOptions}
            value={size}
            onChange={onSize}
          />
          <Choices
            legend="Status"
            name={`${id}-status`}
            options={statusOptions}
            value={status}
            onChange={onStatus}
          />
        </div>
        <div className="flex flex-none items-center gap-3 border-t border-line-soft bg-surface p-4">
          <button
            type="button"
            disabled={active === 0}
            onClick={() => {
              onSize("all");
              onStatus("all");
            }}
            className={buttonClass("secondary", "md")}
          >
            Clear
          </button>
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            className={`${btnPrimary} min-w-0 flex-1`}
          >
            Show {shown} {shown === 1 ? "firm" : "firms"}
          </button>
        </div>
      </dialog>
    </>
  );
}
