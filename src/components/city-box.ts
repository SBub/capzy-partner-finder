import type { City } from "@/lib/queries/firms";

/** The pure rules of the City box on the Firms page: what it offers for the typed text, and what a key does. */

export type CityChoices = {
  /** The typed text with its spaces tidied: what a search would be started for. */
  typed: string;
  /** The saved city the text names exactly (by its label or its key), if any. */
  saved: City | undefined;
  /** The saved cities offered in the list. */
  options: City[];
  /** True when the text is a city we have not saved: only then can a search be started. */
  canSearch: boolean;
};

export function cityChoices(text: string, cities: City[], shownLabel: string): CityChoices {
  const typed = text.replace(/\s+/g, " ").trim();
  const lower = typed.toLowerCase();
  const saved = cities.find(
    (city) => city.cityLabel.toLowerCase() === lower || city.cityKey === lower,
  );
  // While the box still shows the current city, the whole list is offered.
  const options =
    typed === "" || lower === shownLabel.toLowerCase()
      ? cities
      : cities.filter((city) => city.cityLabel.toLowerCase().includes(lower));
  return { typed, saved, options, canSearch: typed.length >= 2 && !saved };
}

/** The option an arrow key highlights. A closed list opens on its first option (Down) or its last (Up); an open one goes round. */
export function cityArrowTarget(
  key: "ArrowDown" | "ArrowUp",
  open: boolean,
  active: number,
  count: number,
): number {
  const step = key === "ArrowDown" ? 1 : -1;
  if (!open) return step === 1 ? 0 : count - 1;
  return (active + step + count) % count;
}

/**
 * What Enter does: "pick" shows a saved city (the highlighted one, else the one the text names), "search" lets the
 * form start a search for the typed city, "nothing" swallows the key because there is nothing to search for.
 */
export function cityEnter(
  choices: CityChoices,
  open: boolean,
  active: number,
): { do: "pick"; city: City } | { do: "search" } | { do: "nothing" } {
  const chosen = open && active >= 0 ? choices.options[active] : choices.saved;
  if (chosen) return { do: "pick", city: chosen };
  return choices.canSearch ? { do: "search" } : { do: "nothing" };
}
