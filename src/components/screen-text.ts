import type { ResetResult, SimulationProgress } from "@/lib/learning/group";

/** Small pure wordings that more than one screen, or a test, needs to get right. */

/** A saved setting of the list rules in plain words: lists joined by commas, objects as "name: value" pairs. */
export function settingText(value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "object") {
    return Array.isArray(value)
      ? value.map(settingText).join(", ") || "none"
      : Object.entries(value as Record<string, unknown>)
          .map(([k, v]) => `${k.replaceAll("_", " ")}: ${settingText(v)}`)
          .join("; ") || "none";
  }
  return String(value);
}

const SOURCE_NAME: Record<string, string> = {
  google_places: "Google listings were",
  companies_house: "Companies House was",
  website: "Firm websites were",
  websites: "Firm websites were",
  anthropic: "Firm websites were",
};

/** Which sources a search ran without, one sentence each. */
export function missingSourcesText(sources: string[]): string[] {
  return sources.map(
    (source) =>
      `${SOURCE_NAME[source] ?? `The source "${source.replaceAll("_", " ")}" was`} not ${source === "anthropic" || source.startsWith("website") ? "read" : "searched"}: key missing.`,
  );
}

/** What "Reset simulated calls" removed and what it kept, as the one message shown afterwards. */
export function resetSummary(result: Extract<ResetResult, { ok: true }>): string {
  const parts = [
    result.callsRemoved === 1 ? "1 simulated call" : `${result.callsRemoved} simulated calls`,
    result.proposalsRemoved > 0
      ? result.proposalsRemoved === 1
        ? "1 script suggestion"
        : `${result.proposalsRemoved} script suggestions`
      : null,
    result.versionsRemoved.length > 0
      ? `script version ${result.versionsRemoved.join(", ")}`
      : null,
  ].filter(Boolean);
  return (
    `Removed: ${parts.join(", ")}. ${result.firmsRestored === 1 ? "1 firm is" : `${result.firmsRestored} firms are`} back to the earlier status.` +
    (result.keptVersions.length > 0
      ? ` Script version ${result.keptVersions.join(", ")} is kept: other calls or suggestions use it.`
      : "")
  );
}

/** What the background worker still has to do for a simulated list, or null when it is all done. */
export function stillAnalysing(
  progress: Pick<SimulationProgress, "analysing" | "suggestionCheckWaiting">,
): { now: string; later: string } | null {
  if (progress.analysing > 0) {
    const n = progress.analysing;
    return {
      now: n === 1 ? "Analysing 1 conversation" : `Analysing ${n} conversations`,
      later: `All simulated calls are done. ${n === 1 ? "1 conversation is" : `${n} conversations are`} still being analysed in the background.`,
    };
  }
  if (progress.suggestionCheckWaiting)
    return {
      now: "Looking for script improvements",
      later:
        "All simulated calls are done. The check for script improvements is still running in the background.",
    };
  return null;
}
