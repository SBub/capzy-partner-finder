import type { VersionComparison } from "@/lib/learning/queries";
import { OUTCOMES, type CallOutcome } from "@/lib/queries/results";

/** The numbers behind the Results page. Pure: the page only draws what these return. */

type Version = VersionComparison["versions"][number];

export type VersionTotals = {
  version: Version;
  /** Calls with a saved result, by how they ended: simulated and real together. */
  outcomes: Record<CallOutcome, number>;
  /** Calls with a saved result: the same calls the tiles count. An open call is not one of them. */
  total: number;
  /** Conversations that were analysed. Doubt rates are out of this number. */
  analysed: number;
};

export function versionTotals(versions: Version[]): VersionTotals[] {
  return versions.map((version) => {
    const outcomes = Object.fromEntries(
      OUTCOMES.map((key) => [
        key,
        (version.outcomes[key]?.simulated ?? 0) + (version.outcomes[key]?.real ?? 0),
      ]),
    ) as Record<CallOutcome, number>;
    return {
      version,
      outcomes,
      total: Object.values(outcomes).reduce((sum, n) => sum + n, 0),
      analysed: version.analysed.simulated + version.analysed.real,
    };
  });
}

/** The tag after a doubt's numbers: whether the script answered it in the calls where it was raised. */
export function doubtTag(raised: number, notAnswered: number): string | null {
  if (raised === 0) return null;
  if (notAnswered === 0) return "script answers it";
  return notAnswered === raised ? "not answered" : `not answered in ${notAnswered} of ${raised}`;
}

/** "1 minute", "12 minutes": a time span rounded to whole minutes. */
export function minutes(ms: number): string {
  const total = Math.round(ms / 60000);
  return total === 1 ? "1 minute" : `${total} minutes`;
}
