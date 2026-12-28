import { Suspense } from "react";
import { BackgroundWork } from "@/components/BackgroundWork";
import { CardsSkeleton, LinesSkeleton } from "@/components/Skeleton";
import { ChecksRunner } from "@/components/ChecksRunner";
import { card, h1, muted } from "@/components/ui";
import { requireActor } from "@/lib/auth/server";
import { getCities } from "@/lib/queries/firms";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default function ChecksPage({ searchParams }: Props) {
  return (
    <div className="max-w-3xl space-y-5">
      <header>
        <h1 className={h1}>Checks</h1>
        <p className={muted}>
          These checks test what the tool shows for a city. Each one says pass, fail or not run,
          with the detail.
        </p>
      </header>
      <Suspense fallback={<LinesSkeleton lines={1} />}>
        <BackgroundWork />
      </Suspense>
      <Suspense fallback={<CardsSkeleton what="the checks" cards={1} />}>
        <Checks searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Checks({ searchParams }: Props) {
  await requireActor();
  const params = await searchParams;
  const cities = await getCities();
  const asked = typeof params.city === "string" ? params.city : "";
  if (cities.length === 0)
    return <p className={card}>No city has been searched yet, so there is nothing to check.</p>;
  return (
    <ChecksRunner
      cities={cities}
      initialCity={cities.some((c) => c.cityKey === asked) ? asked : cities[0].cityKey}
    />
  );
}
