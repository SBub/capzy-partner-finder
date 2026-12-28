import { describe, expect, it } from "vitest";
import { cityArrowTarget, cityChoices, cityEnter } from "@/components/city-box";

const cities = [
  { cityKey: "testcity", cityLabel: "Testcity" },
  { cityKey: "testford", cityLabel: "Testford" },
  { cityKey: "sampleton", cityLabel: "Sampleton" },
];

describe("what the City box offers", () => {
  it("offers every saved city while the box is empty or still shows the current city", () => {
    expect(cityChoices("", cities, "Testcity").options).toEqual(cities);
    expect(cityChoices("testcity", cities, "Testcity").options).toEqual(cities);
  });

  it("narrows the list to the saved cities that contain the typed text, in any case", () => {
    expect(cityChoices("TEST", cities, "Sampleton").options.map((c) => c.cityKey)).toEqual([
      "testcity",
      "testford",
    ]);
    expect(cityChoices("ford", cities, "Sampleton").options.map((c) => c.cityKey)).toEqual([
      "testford",
    ]);
    expect(cityChoices("nowhere", cities, "Sampleton").options).toEqual([]);
  });

  it("knows a saved city by its name or its key, with untidy spaces", () => {
    expect(cityChoices("  TESTFORD ", cities, "Testcity").saved?.cityKey).toBe("testford");
    expect(
      cityChoices("New   Example", [{ cityKey: "new-example", cityLabel: "New Example" }], "").saved
        ?.cityKey,
    ).toBe("new-example");
    expect(
      cityChoices("new-example", [{ cityKey: "new-example", cityLabel: "New Example" }], "").saved
        ?.cityKey,
    ).toBe("new-example");
  });

  it("lets a search start only for a city that is not saved and has at least 2 letters", () => {
    expect(cityChoices("Exampleville", cities, "Testcity").canSearch).toBe(true);
    expect(cityChoices("  Example   Ville ", cities, "Testcity").typed).toBe("Example Ville");
    expect(cityChoices("E", cities, "Testcity").canSearch).toBe(false);
    expect(cityChoices("", cities, "Testcity").canSearch).toBe(false);
    expect(cityChoices("Testford", cities, "Testcity").canSearch).toBe(false);
  });
});

describe("the keyboard in the City box", () => {
  it("opens on the first option with Down and on the last with Up", () => {
    expect(cityArrowTarget("ArrowDown", false, -1, 3)).toBe(0);
    expect(cityArrowTarget("ArrowUp", false, -1, 3)).toBe(2);
  });

  it("goes round the open list", () => {
    expect(cityArrowTarget("ArrowDown", true, 0, 3)).toBe(1);
    expect(cityArrowTarget("ArrowDown", true, 2, 3)).toBe(0);
    expect(cityArrowTarget("ArrowUp", true, 0, 3)).toBe(2);
  });

  it("Enter shows the highlighted city, else the saved city the text names", () => {
    const narrowed = cityChoices("test", cities, "Sampleton");
    expect(cityEnter(narrowed, true, 1)).toEqual({ do: "pick", city: cities[1] });
    expect(cityEnter(cityChoices("Sampleton", cities, "Testcity"), false, -1)).toEqual({
      do: "pick",
      city: cities[2],
    });
  });

  it("Enter starts a search only for a new city, and does nothing for text too short to search", () => {
    expect(cityEnter(cityChoices("Exampleville", cities, "Testcity"), true, -1)).toEqual({
      do: "search",
    });
    expect(cityEnter(cityChoices("E", cities, "Testcity"), false, -1)).toEqual({ do: "nothing" });
    expect(cityEnter(cityChoices("", cities, "Testcity"), false, -1)).toEqual({ do: "nothing" });
  });

  it("Enter never starts a search while a saved city is highlighted", () => {
    expect(cityEnter(cityChoices("test", cities, "Sampleton"), true, 0).do).toBe("pick");
  });
});
