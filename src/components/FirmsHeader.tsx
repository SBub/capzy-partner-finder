import { AppLink as Link } from "@/components/AppLink";
import type { FirmsHeader as FirmsHeaderData } from "@/lib/queries/firms-header";
import { displayName } from "./names";
import { card, h1, h2, link, statusLine } from "./ui";

/** One number with its label, in the pattern of the tiles on the Results page, a size smaller. */
function Tile({ label, value }: { label: string; value: number }) {
  return (
    <div className={`${card} min-w-36 px-4 py-3`}>
      <dt className="text-[13px] font-semibold text-ink-soft">{label}</dt>
      <dd className="mt-1 font-display text-2xl leading-none font-extrabold tracking-[-0.03em] text-ink tabular-nums">
        {value}
      </dd>
    </div>
  );
}

/**
 * Above the Firms list: how many firms are on the list of this city, four numbers about where the
 * list came from, and the first firms that have an opening line. The strip is left out when no firm
 * on the list has a line. Nothing here can phone or email anyone.
 */
export function FirmsHeader({ cityLabel, header }: { cityLabel: string; header: FirmsHeaderData }) {
  const { onList, startWith } = header;
  return (
    <section aria-labelledby="firms-header-title" className="mb-6 space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
        <div className="min-w-[18rem] flex-1">
          <h2 id="firms-header-title" className={h1}>
            {onList} {onList === 1 ? "firm" : "firms"} to call first in {cityLabel}
          </h2>
          <p className={`${statusLine} mt-1.5`}>
            The list is the firms we would phone first, in order. The source of every fact is on
            each firm&apos;s Prep tab.
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Tile label="Firms found" value={header.found} />
          <Tile label="Websites read" value={header.websitesRead} />
          <Tile label="Phone number found" value={header.withNumber} />
          <Tile label="On the list" value={onList} />
        </dl>
      </div>
      {startWith.length > 0 ? (
        <div data-start-with className={`${card} px-4 pt-3 pb-1`}>
          <h3 className={h2}>
            {startWith.length === 1
              ? "Start with this one"
              : `Start with these ${startWith.length}`}
          </h3>
          <ol className="mt-1 divide-y divide-stone-100">
            {startWith.map((firm) => (
              <li
                key={firm.firmId}
                className="grid gap-x-3 gap-y-1 py-2.5 text-[13px] sm:grid-cols-[1.25rem_minmax(0,15rem)_minmax(0,1fr)]"
              >
                <span className="hidden text-right leading-5 text-ink-soft tabular-nums sm:block">
                  <span className="sr-only">Place </span>
                  {firm.position}
                </span>
                <Link href={`/firms/${firm.firmId}`} className={`${link} truncate leading-5`}>
                  {displayName(firm.name)}
                </Link>
                <div className="min-w-0">
                  <p className="leading-5 text-ink">{firm.line}</p>
                  <p
                    className="mt-0.5 line-clamp-2 text-xs leading-snug text-ink-soft"
                    title={firm.quote}
                  >
                    From their site: &ldquo;{firm.quote}&rdquo;
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}
