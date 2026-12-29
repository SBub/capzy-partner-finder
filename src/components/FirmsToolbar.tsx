"use client";
import { useRouter } from "next/navigation";
import {
  useActionState,
  useId,
  useState,
  useTransition,
  type KeyboardEvent,
  type ReactNode,
  type TransitionStartFunction,
} from "react";
import { TopBar } from "./AppLink";
import { cityArrowTarget, cityChoices, cityEnter } from "./city-box";
import type { FormState } from "@/lib/actions/options";
import { startSearchAction } from "@/lib/actions/search";
import type { City } from "@/lib/queries/firms";
import { btnPrimarySmall, h1, input, label } from "./ui";

const empty: FormState = {};

/**
 * One control for the city. Pick a city that is already saved to see its list (this starts nothing),
 * or type any other UK city and press Enter or "Search" to start a search for it.
 */
function CityCombobox({
  cities,
  cityKey,
  cityLabel,
  startNav,
}: {
  cities: City[];
  cityKey: string;
  cityLabel: string;
  /** The list's own transition, so the list can show that another city is on its way. Without it the box keeps its own. */
  startNav?: TransitionStartFunction;
}) {
  const router = useRouter();
  const [ownPending, startOwn] = useTransition();
  const [state, action, pending] = useActionState(startSearchAction, empty);
  const [text, setText] = useState(cityLabel);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const id = useId();

  const choices = cityChoices(text, cities, cityLabel);
  const { options, canSearch } = choices;

  function pick(city: City) {
    setOpen(false);
    setActive(-1);
    setText(city.cityLabel);
    // A transition: the list on screen stays until the other city's list is ready.
    if (city.cityKey !== cityKey)
      (startNav ?? startOwn)(() => router.push(`/?city=${encodeURIComponent(city.cityKey)}`));
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (options.length === 0) return;
      setActive(cityArrowTarget(event.key, open, active, options.length));
      setOpen(true);
    } else if (event.key === "Enter") {
      const enter = cityEnter(choices, open, active);
      if (enter.do === "search") return; // the form is submitted and a search for the typed city starts
      event.preventDefault();
      if (enter.do === "pick") pick(enter.city);
    } else if (event.key === "Escape") {
      if (open) setOpen(false);
      else setText(cityLabel);
      setActive(-1);
    }
  }

  return (
    <>
      <TopBar pending={ownPending} />
      <form action={action} className="flex items-end gap-2">
        <div className="relative w-48">
          <label htmlFor={`${id}-input`} className={label}>
            City
          </label>
          <input
            id={`${id}-input`}
            name="city"
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={open && active >= 0 ? `${id}-option-${active}` : undefined}
            aria-describedby={canSearch ? `${id}-hint` : undefined}
            autoComplete="off"
            maxLength={60}
            placeholder="Pick or type a UK city"
            className={`${input} pr-8`}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setOpen(true);
              setActive(-1);
            }}
            onFocus={(event) => event.target.select()}
            onClick={() => setOpen(true)}
            onBlur={() => {
              setOpen(false);
              setActive(-1);
            }}
            onKeyDown={onKeyDown}
          />
          <button
            type="button"
            tabIndex={-1}
            aria-label="Show saved cities"
            className="absolute right-1 bottom-1 flex size-7 pointer-coarse:bottom-2 items-center justify-center rounded-full text-ink-soft hover:text-ink"
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              setOpen(!open);
              (event.currentTarget.previousElementSibling as HTMLInputElement).focus();
            }}
          >
            <svg
              viewBox="0 0 12 12"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M2.5 4.5 6 8l3.5-3.5" />
            </svg>
          </button>
          <div
            className={`absolute top-full left-0 z-30 mt-1 w-64 rounded-field border border-line bg-surface py-1 shadow-card ${open ? "" : "hidden"}`}
          >
            <ul id={`${id}-list`} role="listbox" aria-label="Saved cities">
              {options.map((city, index) => (
                <li
                  key={city.cityKey}
                  id={`${id}-option-${index}`}
                  role="option"
                  aria-selected={index === active}
                  className={`cursor-pointer px-3 py-1.5 text-[13px] pointer-coarse:py-3 pointer-coarse:text-sm ${index === active ? "bg-mint" : "hover:bg-mint"} ${city.cityKey === cityKey ? "font-semibold" : ""}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(city)}
                >
                  {city.cityLabel}
                  {city.cityKey === cityKey ? (
                    <span className="font-normal text-ink-soft"> (shown now)</span>
                  ) : null}
                </li>
              ))}
            </ul>
            <p
              id={`${id}-hint`}
              className={`px-3 py-1.5 text-xs text-ink-soft ${options.length > 0 ? "border-t border-line-soft" : ""} ${canSearch ? "" : "hidden"}`}
            >
              Not saved yet. Press Enter or Search to look for firms in this city.
            </p>
            {options.length === 0 && !canSearch ? (
              <p className="px-3 py-1.5 text-xs text-ink-soft">Type a UK city to search it.</p>
            ) : null}
          </div>
        </div>
        {canSearch || pending ? (
          <button type="submit" disabled={pending} className={btnPrimarySmall}>
            {pending ? "Starting" : "Search"}
          </button>
        ) : null}
      </form>
      {state.error ? (
        <p role="alert" className="order-last basis-full text-[13px] text-bad">
          {state.error}
        </p>
      ) : null}
    </>
  );
}

/**
 * The one row above the list: title, city, the filters (children) and the count.
 * With `smallScreenFilter` (the list is shown) a small screen gets that one button instead of the City box,
 * and the title names the city, so the city stays on screen while the panel is closed.
 */
export function FirmsToolbar({
  cities,
  cityKey,
  cityLabel,
  count,
  children,
  startNav,
  smallScreenFilter,
}: {
  cities: City[];
  cityKey: string;
  cityLabel: string;
  count?: ReactNode;
  children?: ReactNode;
  startNav?: TransitionStartFunction;
  smallScreenFilter?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
      <h1 className={`${h1} mr-2 leading-9 ${smallScreenFilter ? "max-lg:basis-full" : ""}`}>
        Firms{smallScreenFilter ? <span className="lg:hidden"> in {cityLabel}</span> : null}
      </h1>
      <div className={smallScreenFilter ? "hidden lg:contents" : "contents"}>
        <CityCombobox
          key={cityKey}
          cities={cities}
          cityKey={cityKey}
          cityLabel={cityLabel}
          startNav={startNav}
        />
      </div>
      {smallScreenFilter}
      {children}
      {count}
    </div>
  );
}
