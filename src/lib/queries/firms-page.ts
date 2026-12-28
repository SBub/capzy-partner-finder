import type { SearchRunView } from "@/lib/contracts";
import { simulationProgress, type SimulationProgress } from "@/lib/learning";
import { currentGroup } from "@/lib/pick";
import { getSearchRun } from "@/lib/search";
import { getCities, getFirmList, type City, type FirmList } from "./firms";

export type FirmsPageData = {
  cities: City[];
  /** The city shown: the one asked for, else the one searched last. Empty when no city was ever searched. */
  cityKey: string;
  run: SearchRunView | null;
  list: FirmList | null;
  /** Why the saved list could not be read. */
  readError: string | null;
  simulation: SimulationProgress | null;
};

/**
 * Everything the Firms page shows above "Number needed". The database is far from the server, so the
 * time of the page is the number of reads that wait for one another: whatever does not need an earlier
 * answer is asked at the same moment.
 * `simulation`: also read how the simulated calls of the list stand. Only a sales lead sees that.
 */
export async function loadFirmsPage(
  asked: string,
  { simulation }: { simulation: boolean },
): Promise<FirmsPageData> {
  if (asked) {
    const [cities, city] = await Promise.all([getCities(), loadCity(asked, simulation)]);
    return { cities, cityKey: asked, ...city };
  }
  const cities = await getCities();
  const cityKey = cities[0]?.cityKey ?? "";
  if (!cityKey)
    return { cities, cityKey, run: null, list: null, readError: null, simulation: null };
  return { cities, cityKey, ...(await loadCity(cityKey, simulation)) };
}

/** Never throws: a failed read of the run or the list is returned as `readError`. */
async function loadCity(
  cityKey: string,
  withSimulation: boolean,
): Promise<Omit<FirmsPageData, "cities" | "cityKey">> {
  try {
    const [run, { list, simulation }] = await Promise.all([
      getSearchRun(cityKey),
      loadList(cityKey, withSimulation),
    ]);
    return { run, list, readError: null, simulation };
  } catch (error) {
    const readError = error instanceof Error ? error.message : "unknown error";
    return { run: null, list: null, readError, simulation: null };
  }
}

async function loadList(cityKey: string, withSimulation: boolean) {
  const group = await currentGroup(cityKey);
  if (!group) return { list: null, simulation: null };
  const [list, simulation] = await Promise.all([
    getFirmList(cityKey, group),
    withSimulation
      ? // The list still shows when this cannot be read.
        simulationProgress(group.groupId, { firmIds: group.members.map((m) => m.firmId) }).catch(
          () => null,
        )
      : null,
  ]);
  return { list, simulation };
}
