import { db } from "@/lib/db";
import { FACT } from "@/lib/facts";
import { allRows } from "@/lib/pick/data";
import { SIZE_LABEL } from "./format";

/**
 * Business results. Counted only from the database records (sales_call, status_change, firm_status),
 * never from product analytics events.
 */
export type CallRow = {
  id: string;
  firm_id: string;
  script_version: number;
  is_simulated: boolean;
  started_at: string;
  ended_at: string | null;
  result: string | null;
};

const SPOKE = new Set(["joined", "not_interested", "call_back", "do_not_contact"]);

// ---- the Results page -------------------------------------------------------------------------------

export const OUTCOMES = [
  "joined",
  "call_back",
  "not_interested",
  "no_answer",
  "do_not_contact",
] as const;
export type CallOutcome = (typeof OUTCOMES)[number];
export type OutcomeCounts = Record<CallOutcome, number>;

export type ResultsOverview = {
  /** Calls with a saved result, on the team's script. Every number on the Results page counts these. */
  callsWithResult: number;
  /** Of those: calls where someone was spoken to, and calls that ended in "joined". */
  callsReached: number;
  callsJoined: number;
  callsWithoutResult: number;
  firmsCalled: number;
  /** Firms in the lists where calling has started. */
  firmsInLists: number;
  /** Firms where someone was spoken to, and firms that joined. */
  firmsReached: number;
  firmsJoined: number;
  /** By type of firm as known at first contact. Only types that have calls. */
  byType: { key: string; label: string; outcomes: OutcomeCounts; total: number }[];
  /** By estimated clients in Capzy's sectors. Only bands that have calls. */
  byEstimate: { key: string; label: string; joined: number; notJoined: number; total: number }[];
  /** Time between pressing Call and saving the result, real calls only: a simulated call has no duration. */
  realCallMs: number;
};

const emptyCounts = (): OutcomeCounts => ({
  joined: 0,
  call_back: 0,
  not_interested: 0,
  no_answer: 0,
  do_not_contact: 0,
});
const isOutcome = (value: string | null): value is CallOutcome =>
  (OUTCOMES as readonly string[]).includes(value ?? "");
const ESTIMATE_BANDS = [
  { key: "under_30", label: "Under 30 clients", fits: (n: number) => n < 30 },
  { key: "30_to_70", label: "30 to 70 clients", fits: (n: number) => n >= 30 && n <= 70 },
  { key: "over_70", label: "Over 70 clients", fits: (n: number) => n > 70 },
];

/** What the Results page draws, counted from the saved calls. Nothing here comes from analytics events. */
export async function getResultsOverview(): Promise<ResultsOverview> {
  const calls = await allRows<CallRow>((from, to) =>
    // Versions above zero are the team's script; anything else is a line made for a check.
    db()
      .from("sales_call")
      .select("id, firm_id, script_version, is_simulated, started_at, ended_at, result")
      .gt("script_version", 0)
      .order("id")
      .range(from, to),
  );
  const firmIds = [...new Set(calls.map((c) => c.firm_id))];

  const snapshots = await allRows<{ firm_id: string; size: string | null }>((from, to) =>
    db()
      .from("firm_profile_snapshot")
      .select("firm_id, size:snapshot->firm->>size_label")
      .order("firm_id")
      .range(from, to),
  );
  const sizeByFirm = new Map(snapshots.map((s) => [s.firm_id, s.size ?? "not_confirmed"]));

  // The lists these firms are in, to say "7 of 20". Example lists are left out.
  const members = await allRows<{ group_id: string; firm_id: string }>((from, to) =>
    db()
      .from("group_member")
      .select("group_id, firm_id, firm_group!inner(is_demo)")
      .eq("firm_group.is_demo", false)
      .order("group_id")
      .order("firm_id")
      .range(from, to),
  );

  const estimateByFirm = new Map<string, number>();
  for (let at = 0; at < firmIds.length; at += 200) {
    const { data, error } = await db()
      .from("fact")
      .select("firm_id, status, value")
      .eq("key", FACT.estClientsInSectors)
      .is("superseded_at", null)
      .is("removed_at", null)
      .in("firm_id", firmIds.slice(at, at + 200));
    if (error) throw new Error(error.message);
    for (const fact of (data ?? []) as {
      firm_id: string;
      status: string;
      value: { total?: unknown } | null;
    }[]) {
      if (fact.status === "found" && typeof fact.value?.total === "number")
        estimateByFirm.set(fact.firm_id, fact.value.total);
    }
  }

  return summariseResults(calls, sizeByFirm, estimateByFirm, members);
}

/**
 * The counting itself, from rows already read. `sizeByFirm` is the type of firm at first contact,
 * `estimateByFirm` the estimated clients in Capzy's sectors, `members` the firms of the real lists.
 */
export function summariseResults(
  calls: CallRow[],
  sizeByFirm: Map<string, string>,
  estimateByFirm: Map<string, number>,
  members: { group_id: string; firm_id: string }[],
): ResultsOverview {
  const firmIds = [...new Set(calls.map((c) => c.firm_id))];
  const done = calls.filter((c) => isOutcome(c.result));

  const called = new Set(firmIds);
  const startedGroups = new Set(
    members.filter((m) => called.has(m.firm_id)).map((m) => m.group_id),
  );
  const firmsInLists = new Set([
    ...members.filter((m) => startedGroups.has(m.group_id)).map((m) => m.firm_id),
    ...firmIds,
  ]).size;

  const byType = ["solo", "small_team", "larger_firm", "not_confirmed"]
    .map((key) => {
      const outcomes = emptyCounts();
      for (const call of done)
        if ((sizeByFirm.get(call.firm_id) ?? "not_confirmed") === key)
          outcomes[call.result as CallOutcome] += 1;
      return {
        key,
        label: SIZE_LABEL[key],
        outcomes,
        total: Object.values(outcomes).reduce((sum, n) => sum + n, 0),
      };
    })
    .filter((row) => row.total > 0);

  const byEstimate = ESTIMATE_BANDS.map((band) => {
    const mine = done.filter((call) => {
      const estimate = estimateByFirm.get(call.firm_id);
      return estimate !== undefined && band.fits(estimate);
    });
    const joined = mine.filter((call) => call.result === "joined").length;
    return {
      key: band.key,
      label: band.label,
      joined,
      notJoined: mine.length - joined,
      total: mine.length,
    };
  }).filter((row) => row.total > 0);

  let realCallMs = 0;
  for (const call of calls) {
    if (!call.is_simulated && call.ended_at)
      realCallMs += Math.max(
        0,
        new Date(call.ended_at).getTime() - new Date(call.started_at).getTime(),
      );
  }

  return {
    callsWithResult: done.length,
    callsReached: done.filter((c) => SPOKE.has(c.result as string)).length,
    callsJoined: done.filter((c) => c.result === "joined").length,
    callsWithoutResult: calls.filter((c) => !c.ended_at).length,
    firmsCalled: firmIds.length,
    firmsInLists,
    firmsReached: new Set(done.filter((c) => SPOKE.has(c.result as string)).map((c) => c.firm_id))
      .size,
    firmsJoined: new Set(done.filter((c) => c.result === "joined").map((c) => c.firm_id)).size,
    byType,
    byEstimate,
    realCallMs,
  };
}
