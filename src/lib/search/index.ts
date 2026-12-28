/**
 * City search: fills the pool of accounting firms for a typed city.
 * It writes firms, offices, facts, pool membership and possible duplicates.
 * It never writes a status, a call, a status change or "do not contact".
 */
import { db, must } from "@/lib/db";
import type {
  CityKey,
  GetSearchRun,
  RunSearchStep,
  SearchRunView,
  StartSearch,
} from "@/lib/contracts";
import { runSteps, type Run } from "./engine";
import { STEPS } from "./steps";
import { poolCount } from "./store";

export { practicePlaceId } from "./practice";

/** What was typed, lower case, trimmed, single spaces. */
export const cityKey: CityKey = (cityLabel) => cityLabel.trim().toLowerCase().replace(/\s+/g, " ");

async function view(run: Run): Promise<SearchRunView> {
  return {
    id: run.id,
    cityKey: run.city_key,
    cityLabel: run.city_label,
    status: run.status,
    step: run.step,
    progressText: run.progress?.text ?? (run.status === "running" ? "Starting" : ""),
    firmsInPool: await poolCount(run.city_key),
    missingSources: run.missing_sources ?? [],
    error: run.error,
  };
}

async function running(key: string): Promise<{ id: string } | null> {
  const rows = must(
    await db().from("search_run").select("id").eq("city_key", key).eq("status", "running"),
  ) as { id: string }[];
  return rows[0] ?? null;
}

/** Starts a search, or returns the one already running for this city (the unique index allows only one). */
export const startSearch: StartSearch = async (cityLabel, actor) => {
  const key = cityKey(cityLabel);
  if (!key) throw new Error("Type a city name");
  const existing = await running(key);
  if (existing) return { runId: existing.id, alreadyRunning: true };
  const { data, error } = await db()
    .from("search_run")
    .insert({ city_key: key, city_label: cityLabel.trim().replace(/\s+/g, " "), started_by: actor })
    .select("id")
    .single();
  if (error) {
    // 23505 = someone started the same city at the same moment: theirs is the run.
    const other = error.code === "23505" ? await running(key) : null;
    if (other) return { runId: other.id, alreadyRunning: true };
    throw new Error(error.message);
  }
  return { runId: data.id, alreadyRunning: false };
};

/** Does about `budgetMs` of work, saves progress and returns. Call again until status is "done" or "failed". */
export const runSearchStep: RunSearchStep = async (runId, budgetMs = 20_000) =>
  view(await runSteps(STEPS, runId, budgetMs));

/** The latest search for a city, or null when it was never searched. */
export const getSearchRun: GetSearchRun = async (key) => {
  const rows = must(
    await db()
      .from("search_run")
      .select("*")
      .eq("city_key", key)
      .order("started_at", { ascending: false })
      .limit(1),
  ) as Run[];
  return rows.length ? view(rows[0]) : null;
};
