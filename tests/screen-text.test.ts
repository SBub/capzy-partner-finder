import { describe, expect, it } from "vitest";
import {
  missingSourcesText,
  resetSummary,
  settingText,
  stillAnalysing,
} from "@/components/screen-text";

describe("a list rule setting in plain words", () => {
  it("writes simple values as they are", () => {
    expect(settingText(20)).toBe("20");
    expect(settingText("solo first")).toBe("solo first");
    expect(settingText(false)).toBe("false");
  });

  it("writes none for nothing, an empty list and an empty object", () => {
    expect(settingText(null)).toBe("none");
    expect(settingText(undefined)).toBe("none");
    expect(settingText([])).toBe("none");
    expect(settingText({})).toBe("none");
  });

  it("joins a list with commas and an object as name and value, with spaces for underscores", () => {
    expect(settingText(["solo", "small_team"])).toBe("solo, small_team");
    expect(settingText({ per_group: 20, solo_places: 10 })).toBe("per group: 20; solo places: 10");
    expect(settingText({ left_out: ["lender", "broker"], min_clients: null })).toBe(
      "left out: lender, broker; min clients: none",
    );
  });
});

describe("saying which sources a search ran without", () => {
  it("says searched for the registers and read for the websites", () => {
    expect(missingSourcesText(["companies_house"])).toEqual([
      "Companies House was not searched: key missing.",
    ]);
    expect(missingSourcesText(["google_places"])).toEqual([
      "Google listings were not searched: key missing.",
    ]);
    expect(missingSourcesText(["anthropic"])).toEqual([
      "Firm websites were not read: key missing.",
    ]);
    expect(missingSourcesText(["websites"])).toEqual(["Firm websites were not read: key missing."]);
  });

  it("names a source it does not know in plain words", () => {
    expect(missingSourcesText(["web_search"])).toEqual([
      'The source "web search" was not searched: key missing.',
    ]);
  });

  it("says nothing when no source is missing", () => {
    expect(missingSourcesText([])).toEqual([]);
  });
});

describe("the message after Reset simulated calls", () => {
  const base = {
    ok: true as const,
    callsRemoved: 20,
    firmsRestored: 20,
    proposalsRemoved: 0,
    versionsRemoved: [],
    keptVersions: [],
    profilesRemoved: 0,
  };

  it("counts calls and firms, with the singular for one", () => {
    expect(resetSummary(base)).toBe(
      "Removed: 20 simulated calls. 20 firms are back to the earlier status.",
    );
    expect(resetSummary({ ...base, callsRemoved: 1, firmsRestored: 1 })).toBe(
      "Removed: 1 simulated call. 1 firm is back to the earlier status.",
    );
  });

  it("adds the suggestions and script versions that went with the calls", () => {
    expect(resetSummary({ ...base, proposalsRemoved: 1, versionsRemoved: [2] })).toBe(
      "Removed: 20 simulated calls, 1 script suggestion, script version 2. 20 firms are back to the earlier status.",
    );
    expect(resetSummary({ ...base, proposalsRemoved: 3, versionsRemoved: [2, 3] })).toContain(
      "3 script suggestions, script version 2, 3.",
    );
  });

  it("says which script version was kept because other calls or suggestions use it", () => {
    expect(resetSummary({ ...base, keptVersions: [2] })).toBe(
      "Removed: 20 simulated calls. 20 firms are back to the earlier status. Script version 2 is kept: other calls or suggestions use it.",
    );
  });
});

describe("what is said while a simulated list is being analysed", () => {
  it("counts the conversations that still wait", () => {
    expect(stillAnalysing({ analysing: 12, suggestionCheckWaiting: true })).toEqual({
      now: "Analysing 12 conversations",
      later:
        "All simulated calls are done. 12 conversations are still being analysed in the background.",
    });
    expect(stillAnalysing({ analysing: 1, suggestionCheckWaiting: false })?.later).toBe(
      "All simulated calls are done. 1 conversation is still being analysed in the background.",
    );
  });

  it("does not call the result final while the check for suggestions is owed", () => {
    expect(stillAnalysing({ analysing: 0, suggestionCheckWaiting: true })?.now).toBe(
      "Looking for script improvements",
    );
    expect(stillAnalysing({ analysing: 0, suggestionCheckWaiting: false })).toBeNull();
  });
});
