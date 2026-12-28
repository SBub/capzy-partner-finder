import { Suspense, cache, type ReactNode } from "react";
import { FirmsHeader } from "@/components/FirmsHeader";
import { FirmTable } from "@/components/FirmTable";
import { FirmsToolbar } from "@/components/FirmsToolbar";
import { NumberNeeded } from "@/components/NumberNeeded";
import {
  MissingSources,
  PickFirstGroupButton,
  SearchAgainButton,
  SearchProgress,
} from "@/components/Search";
import { FirmsHeaderSkeleton, FirmsListSkeleton } from "@/components/Skeleton";
import { TrackOnMount } from "@/components/Tracking";
import { card, statusLine } from "@/components/ui";
import { requireActor } from "@/lib/auth/server";
import type { SearchRunView } from "@/lib/contracts";
import { getCities, getFirmList, type FirmList } from "@/lib/queries/firms";
import { getFirmsHeader, type FirmsHeader as FirmsHeaderData } from "@/lib/queries/firms-header";
import { simulationProgress, type SimulationProgress } from "@/lib/learning";
import { numberNeeded } from "@/lib/pick";
import { getSearchRun } from "@/lib/search";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Asked once per page view, by the summary and by the list. */
const savedCities = cache(getCities);

export default function FirmsPage({ searchParams }: Props) {
  return (
    <>
      {/* Its own boundary: the summary shows as soon as its numbers are read, whatever the list is doing. */}
      <Suspense fallback={<FirmsHeaderSkeleton />}>
        <CitySummary searchParams={searchParams} />
      </Suspense>
      <Suspense fallback={<FirmsListSkeleton />}>
        <CityList searchParams={searchParams} />
      </Suspense>
    </>
  );
}

/** The headline, the four numbers and the first opening lines of the city shown. Nothing when there is no list. */
async function CitySummary({ searchParams }: Props) {
  await requireActor();
  const params = await searchParams;
  const asked = typeof params.city === "string" ? params.city.trim().slice(0, 80) : "";
  let cityLabel = "";
  let header: FirmsHeaderData | null = null;
  try {
    const cities = await savedCities();
    const cityKey = asked || cities[0]?.cityKey || "";
    if (!cityKey) return null;
    cityLabel = cities.find((city) => city.cityKey === cityKey)?.cityLabel ?? cityKey;
    header = await getFirmsHeader(cityKey);
  } catch {
    header = null; // secondary: the list below does not depend on it
  }
  return header ? <FirmsHeader cityLabel={cityLabel} header={header} /> : null;
}

async function CityList({ searchParams }: Props) {
  const actor = await requireActor();
  const params = await searchParams;
  const asked = typeof params.city === "string" ? params.city.trim().slice(0, 80) : "";
  const cities = await savedCities();
  const cityKey = asked || cities[0]?.cityKey || "";

  if (!cityKey) {
    return (
      <div className="space-y-3">
        <FirmsToolbar cities={cities} cityKey="" cityLabel="" />
        <p className={statusLine}>
          No city has been searched yet. Type a UK city in the City box and press Search.
        </p>
      </div>
    );
  }

  // Everything below is read from our own database only, so it still shows when outside services are down.
  let run: SearchRunView | null = null;
  let list: FirmList | null = null;
  let readError: string | null = null;
  try {
    [run, list] = await Promise.all([getSearchRun(cityKey), getFirmList(cityKey)]);
  } catch (error) {
    readError = error instanceof Error ? error.message : "unknown error";
  }
  // Only a sales lead runs the simulated calls of a list. The list still shows when this cannot be read.
  let simulation: SimulationProgress | null = null;
  let simulationBusy = false;
  if (list && actor.role === "sales_lead") {
    try {
      simulation = await simulationProgress(list.groupId);
      // Someone else holds the run of this list (the lease in the database says so).
      simulationBusy =
        simulation?.runInProgress != null && simulation.runInProgress.by !== actor.name;
    } catch {
      simulation = null;
    }
  }
  const cityLabel =
    run?.cityLabel ?? cities.find((c) => c.cityKey === cityKey)?.cityLabel ?? cityKey;
  const notesMissing = list?.rows.filter((row) => row.notesMissing).length ?? 0;

  // Short lines above the list, only when there is something to say.
  const lines: ReactNode[] = [];
  if (readError)
    lines.push(
      <p key="read" role="alert" className={`${statusLine} text-bad`}>
        The saved list could not be read: {readError}
      </p>,
    );
  if (run?.status === "running") lines.push(<SearchProgress key={run.id} initial={run} />);
  if (run?.status === "failed") {
    lines.push(
      <div key="failed" role="alert" className={`${statusLine} text-bad`}>
        The last search stopped: {(run.error ?? "unknown error").replace(/[.\s]+$/, "")}. What was
        found is saved.
        <SearchAgainButton cityLabel={cityLabel} />
      </div>,
    );
  }
  if (run && run.status !== "running" && run.missingSources.length > 0)
    lines.push(<MissingSources key="missing" sources={run.missingSources} />);
  if (!run && !list && !readError)
    lines.push(
      <p key="never" className={statusLine}>
        This city has not been searched yet. Press Search to start.
      </p>,
    );
  if (list?.isDemo)
    lines.push(
      <p key="demo" className={statusLine}>
        Example data.
      </p>,
    );
  if (list?.note)
    lines.push(
      <p key="note" className={`${statusLine} text-warn`}>
        {list.note}
      </p>,
    );
  if (notesMissing > 0) {
    lines.push(
      <p key="notes" className={`${statusLine} font-semibold text-warn`}>
        {notesMissing === 1 ? "1 firm has" : `${notesMissing} firms have`} notes missing. Please
        open {notesMissing === 1 ? "it" : "them"} and save the result of the call.
      </p>,
    );
  }
  const status = lines.length > 0 ? <div className="space-y-1">{lines}</div> : null;

  if (!list) {
    return (
      <section aria-label={`Firms in ${cityLabel}`} className="space-y-3">
        <FirmsToolbar cities={cities} cityKey={cityKey} cityLabel={cityLabel} />
        {status}
        {run?.status === "done" && !readError ? (
          <div className={`${card} space-y-3 text-sm`}>
            <p>The search is finished, but the first group of firms has not been chosen yet.</p>
            <PickFirstGroupButton cityKey={cityKey} />
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <section aria-label={`Firms in ${cityLabel}`}>
      <FirmTable
        rows={list.rows}
        cities={cities}
        cityKey={cityKey}
        cityLabel={cityLabel}
        status={status}
        simulation={
          list && simulation
            ? { groupId: list.groupId, progress: simulation, busy: simulationBusy }
            : undefined
        }
        caption={
          <p className="text-xs text-ink-soft">
            Group {list.seq} for {cityLabel}, chosen with list rules version {list.rulesVersion}.
            {run?.status === "done" ? ` ${run.firmsInPool} firms are saved for this city.` : ""} The
            order is our starting guess.
          </p>
        }
      />
      <TrackOnMount
        event="list_shown"
        props={{
          city_key: cityKey,
          firms_found: list.rows.length,
          group_seq: list.seq,
          is_demo: list.isDemo,
        }}
      />
      {notesMissing > 0 ? (
        <TrackOnMount
          event="notes_missing_shown"
          props={{ city_key: cityKey, firms: notesMissing, is_demo: list.isDemo }}
        />
      ) : null}
      {list.isDemo ? null : (
        <Suspense fallback={null}>
          <NumberNeededSection cityKey={cityKey} cityLabel={cityLabel} />
        </Suspense>
      )}
    </section>
  );
}

/** Firms left out of the 20 only because no phone number was found. Loaded after the list; shows nothing when there are none. */
async function NumberNeededSection({ cityKey, cityLabel }: { cityKey: string; cityLabel: string }) {
  let firms: Awaited<ReturnType<typeof numberNeeded>> = [];
  try {
    firms = await numberNeeded(cityKey, 200);
  } catch {
    firms = []; // secondary: the list above does not depend on it
  }
  return <NumberNeeded firms={firms} cityLabel={cityLabel} />;
}
