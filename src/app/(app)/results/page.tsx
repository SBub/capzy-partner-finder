import { Suspense } from "react";
import { AppLink as Link } from "@/components/AppLink";
import {
  PLAIN_COLOR,
  RateAxis,
  RateBars,
  RateHeading,
  VersionLegend,
  versionColor,
  percent,
  type RateRow,
} from "@/components/charts";
import { InfoTip } from "@/components/InfoTip";
import { doubtTag, minutes, versionTotals } from "@/components/results-numbers";
import { ResultsSkeleton } from "@/components/Skeleton";
import { card, h1, h2, link, muted } from "@/components/ui";
import { requireActor } from "@/lib/auth/server";
import {
  SIMULATOR_RULE_TEXT,
  VERSION_SET_TEXT,
  openProposals,
  versionComparison,
  type VersionComparison,
} from "@/lib/learning";
import {
  OUTCOMES,
  getResultsOverview,
  type CallOutcome,
  type ResultsOverview,
} from "@/lib/queries/results";
import { RESULT_LABEL } from "@/lib/queries/format";

/** Two script versions are compared only when each has this many calls with a result. */
const ENOUGH_TO_COMPARE = 10;
/** A kind of firm with fewer calls than this gets no bar. */
const ENOUGH_FOR_A_GROUP = 5;

export default function ResultsPage() {
  return (
    <div className="space-y-5">
      <h1 className={h1}>Results</h1>
      <Suspense fallback={<ResultsSkeleton />}>
        <Results />
      </Suspense>
    </div>
  );
}

function Tile({
  label,
  value,
  of,
  note,
  href,
}: {
  label: string;
  value: number;
  of?: number;
  note?: string;
  href?: string;
}) {
  const body = (
    <>
      <p className="text-[13px] font-semibold text-ink-soft max-lg:whitespace-nowrap">{label}</p>
      <p className="mt-1 font-display text-[32px] leading-none font-extrabold tracking-[-0.03em] text-ink tabular-nums">
        {value}
        {of !== undefined ? (
          // Beside the number on a wide screen. On a small one the tiles are narrow: the big number stands
          // alone and this part sits under it, always on one line.
          <span className="ml-1.5 text-base font-semibold tracking-normal whitespace-nowrap text-ink-soft max-lg:mt-1.5 max-lg:ml-0 max-lg:block max-lg:text-sm max-lg:leading-5">
            of {of} · {percent(value, of)}%
          </span>
        ) : null}
      </p>
      {note ? <p className="mt-1.5 text-xs text-ink-soft">{note}</p> : null}
    </>
  );
  return href ? (
    <Link href={href} className={`${card} block p-4 hover:border-ink`}>
      {body}
    </Link>
  ) : (
    <div className={`${card} p-4`}>{body}</div>
  );
}

/** The same gap between the groups of rows in every chart. */
const groups = "space-y-2";
const tagClass =
  "ml-1 rounded border border-line px-1 py-px text-[11px] font-semibold text-ink-soft";

type Version = VersionComparison["versions"][number];

function Charts({
  overview,
  versions,
  suggestionFor,
}: {
  overview: ResultsOverview;
  versions: Version[];
  suggestionFor: Set<string>;
}) {
  const counted = versionTotals(versions);
  const withCalls = counted
    .filter((item) => item.total > 0)
    .sort((a, b) => b.version.version - a.version.version);
  if (withCalls.length === 0)
    return <p className={muted}>Not enough calls yet: no call has a saved result.</p>;

  const comparing = withCalls.length > 1;
  const legend = comparing ? (
    <VersionLegend
      items={withCalls.map((item) => ({
        label: `Version ${item.version.version}`,
        color: versionColor(item.version.version),
      }))}
    />
  ) : null;
  const waiting = counted.filter((item) => item.total === 0).map((item) => item.version.version);

  const outcomeRows = (key: CallOutcome): RateRow[] =>
    withCalls.map((item) => ({
      key: `${key}-${item.version.version}`,
      label: `Version ${item.version.version}`,
      name: `${RESULT_LABEL[key] ?? key}, version ${item.version.version}`,
      count: item.outcomes[key],
      total: item.total,
      color: versionColor(item.version.version),
      tooFew: comparing && item.total < ENOUGH_TO_COMPARE ? "too few calls" : undefined,
    }));
  const shownOutcomes = OUTCOMES.filter(
    (key) => key === "joined" || withCalls.some((item) => item.outcomes[key] > 0),
  );
  const comparable = withCalls.filter((item) => item.total >= ENOUGH_TO_COMPARE);

  // Doubts: the share of analysed conversations in which each was raised.
  const withDoubts = withCalls.filter((item) => item.analysed > 0);
  const doubtLabels = new Map<string, string>();
  for (const item of withDoubts)
    for (const doubt of item.version.doubts)
      if (!doubtLabels.has(doubt.type)) doubtLabels.set(doubt.type, doubt.label);
  const shareIn = (item: (typeof withDoubts)[number], type: string) =>
    (item.version.doubts.find((doubt) => doubt.type === type)?.callsRaised ?? 0) / item.analysed;
  const doubtTypes = [...doubtLabels.keys()].sort((a, b) =>
    withDoubts[0] ? shareIn(withDoubts[0], b) - shareIn(withDoubts[0], a) : 0,
  );

  // One doubt: a row per version, labelled and coloured exactly as in the chart above.
  const doubtRows = (type: string): RateRow[] => {
    const label = doubtLabels.get(type) ?? type;
    return withDoubts.map((item) => {
      const doubt = item.version.doubts.find((entry) => entry.type === type);
      const raised = doubt?.callsRaised ?? 0;
      const tag = doubtTag(raised, doubt?.callsNotAnswered ?? 0);
      return {
        key: `${type}-${item.version.version}`,
        name: `${label}, version ${item.version.version}`,
        label: comparing ? `Version ${item.version.version}` : doubtLabel(type),
        count: raised,
        total: item.analysed,
        color: versionColor(item.version.version),
        tooFew: comparing && item.analysed < ENOUGH_TO_COMPARE ? "too few calls" : undefined,
        tag: tag ? <span className={tagClass}>{tag}</span> : undefined,
      };
    });
  };
  const doubtLabel = (type: string) => {
    const label = doubtLabels.get(type) ?? type;
    return suggestionFor.has(type) ? (
      <Link href="/script" className={link}>
        {label}
      </Link>
    ) : (
      label
    );
  };

  const typeRows: RateRow[] = overview.byType.map((row) => ({
    key: row.key,
    label: row.label,
    name: row.label,
    count: row.outcomes.joined,
    total: row.total,
    color: PLAIN_COLOR,
    tooFew: row.total < ENOUGH_FOR_A_GROUP ? "too few calls" : undefined,
  }));
  const estimateRows: RateRow[] = overview.byEstimate.map((row) => ({
    key: row.key,
    label: row.label,
    name: row.label,
    count: row.joined,
    total: row.total,
    color: PLAIN_COLOR,
    tooFew: row.total < ENOUGH_FOR_A_GROUP ? "too few calls" : undefined,
  }));

  return (
    <>
      <section aria-labelledby="by-script" className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <div className="flex items-center gap-2">
            <h2 id="by-script" className={h2}>
              Which script works
            </h2>
            <InfoTip
              about="how to read this comparison"
              text={`${VERSION_SET_TEXT} ${SIMULATOR_RULE_TEXT}`}
            />
          </div>
          {legend}
        </div>
        {comparable.length > 1 ? (
          <p className="text-sm text-ink">
            {comparable
              .map(
                (item, index) =>
                  `${index === 0 ? "Version" : "version"} ${item.version.version}: ${percent(item.outcomes.joined, item.total)}% joined`,
              )
              .join(", ")}
            .
          </p>
        ) : null}
        <div className={groups}>
          {shownOutcomes.map((key) => (
            <div key={key}>
              <RateHeading strong={key === "joined"}>{RESULT_LABEL[key] ?? key}</RateHeading>
              <RateBars
                caption={`Share of calls that ended in "${RESULT_LABEL[key] ?? key}", by script version`}
                rows={outcomeRows(key)}
                unit="calls with a result"
              />
            </div>
          ))}
        </div>
        <RateAxis />
        {waiting.length > 0 ? (
          <p className="text-xs text-ink-soft">
            {waiting.map((version) => `Version ${version}`).join(", ")}: no calls with a result yet.
          </p>
        ) : null}
      </section>

      {doubtTypes.length > 0 ? (
        <section aria-labelledby="by-doubt" className={`${card} space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <div>
              <h2 id="by-doubt" className={h2}>
                Which doubts stop people
              </h2>
              <p className="text-xs text-ink-soft">
                Share of analysed conversations in which the doubt was raised (
                {withDoubts
                  .map(
                    (item) =>
                      `${comparing ? `version ${item.version.version}: ` : ""}${item.analysed}`,
                  )
                  .join(", ")}{" "}
                analysed).
              </p>
            </div>
            {legend}
          </div>
          {comparing ? (
            <div className={groups}>
              {doubtTypes.map((type) => (
                <div key={type}>
                  <RateHeading>{doubtLabel(type)}</RateHeading>
                  <RateBars
                    caption={`"${doubtLabels.get(type) ?? type}": share of analysed conversations in which it was raised, by script version`}
                    rows={doubtRows(type)}
                    unit="analysed conversations"
                  />
                </div>
              ))}
            </div>
          ) : (
            <RateBars
              caption="Share of analysed conversations in which each doubt was raised"
              rows={doubtTypes.flatMap(doubtRows)}
              unit="analysed conversations"
            />
          )}
          <RateAxis />
        </section>
      ) : null}

      {typeRows.length > 0 ? (
        <section aria-labelledby="by-firm" className={`${card} space-y-3`}>
          <div>
            <h2 id="by-firm" className={h2}>
              Which firms respond
            </h2>
            <p className="text-xs text-ink-soft">
              Share of calls that ended in &quot;joined&quot;.
            </p>
          </div>
          <div className={groups}>
            <div>
              <RateHeading>By type of firm</RateHeading>
              <RateBars
                caption="Share of calls that ended in joined, by type of firm"
                rows={typeRows}
                unit="calls with a result"
              />
            </div>
            {estimateRows.length > 0 ? (
              <div>
                <RateHeading>By estimated clients in Capzy&apos;s sectors</RateHeading>
                <RateBars
                  caption="Share of calls that ended in joined, by estimated clients"
                  rows={estimateRows}
                  unit="calls with a result"
                />
              </div>
            ) : null}
          </div>
          <RateAxis />
        </section>
      ) : null}
    </>
  );
}

async function Results() {
  const actor = await requireActor();
  // Script suggestions are a sales lead's business: only a lead sees their count and the links to them.
  const lead = actor.role === "sales_lead";
  const [overview, comparison, open] = await Promise.all([
    getResultsOverview(),
    versionComparison().catch(() => null),
    openProposals().catch(() => []),
  ]);

  if (overview.firmsCalled === 0) {
    return (
      <p className="text-sm">
        No calls yet. Start with the{" "}
        <Link href="/" className={link}>
          Firms list
        </Link>
        .
      </p>
    );
  }
  const total = overview.callsWithResult;

  return (
    <>
      <p className="-mt-3 text-sm text-ink-soft">
        Tiles and rates count calls with a saved result: {total} so far
        {overview.callsWithoutResult > 0
          ? ` (${overview.callsWithoutResult === 1 ? "1 more call is" : `${overview.callsWithoutResult} more calls are`} open and not counted)`
          : ""}
        . Doubts are counted in analysed conversations, which can include a call that is still open.
      </p>
      {/* One tile per row on the narrowest phones, where two would break their titles; then two, then four. */}
      <div className="grid grid-cols-2 gap-3 max-[419px]:grid-cols-1 lg:grid-cols-4">
        <Tile
          label="Calls with a result"
          value={total}
          note={`${overview.firmsCalled} of ${overview.firmsInLists} firms in the lists where calling has started`}
        />
        <Tile label="Reached a person" value={overview.callsReached} of={total} />
        <Tile label="Joined" value={overview.callsJoined} of={total} />
        {lead ? (
          <Tile
            label="Open script suggestions"
            value={open.length}
            href="/script"
            note={open.length > 0 ? "Open the Script page to decide" : undefined}
          />
        ) : null}
      </div>

      <Charts
        overview={overview}
        versions={comparison?.versions ?? []}
        suggestionFor={new Set(lead ? open.map((proposal) => proposal.doubtType) : [])}
      />

      {overview.realCallMs > 0 ? (
        <p className="text-sm">
          Call time in the tool: {minutes(overview.realCallMs)}, between pressing Call and saving
          the result.
        </p>
      ) : null}
      <p className="text-xs text-ink-soft">Not measured yet: clients referred, clients funded.</p>
    </>
  );
}
