import type { ReactNode } from "react";
import { countWords, sizeBasisWords, type SizeBasis } from "@/lib/extract/size";
import { FACT, SECTOR_LABEL, type FactKey, type FactRow, type SectorId } from "@/lib/facts";
import { formatDay } from "@/lib/queries/format";
import { ClampQuote } from "./ClampQuote";
import { SourceLink } from "./Tracking";

const SOURCE_NAME: Record<string, string> = {
  companies_house: "Companies House",
  google_places: "Google listing",
  website: "The firm's website",
  derived: "Counted from Companies House records",
};

const FACT_LABEL: Record<FactKey, string> = {
  [FACT.estClientsInSectors]: "Clients in Capzy's sectors",
  [FACT.estClients]: "Clients (all companies at the address)",
  [FACT.sharedOffice]: "Shared office",
  [FACT.chStatus]: "Companies House status",
  [FACT.chIncorporatedOn]: "Company formed on",
  [FACT.chSicCodes]: "Business type codes",
  [FACT.chOwners]: "Owners",
  [FACT.chOfficers]: "Active officers",
  [FACT.webUrl]: "Website",
  [FACT.webIsPractice]: "Is an accounting practice",
  [FACT.webSectors]: "Sectors named on the website",
  [FACT.webBody]: "Professional body",
  [FACT.webFinanceOffer]: "Finance offer",
  [FACT.webAccountantCount]: "Accountants shown on the website",
  [FACT.webNationalChain]: "Part of a national chain",
  [FACT.webPracticeName]: "Name on its website",
  [FACT.webPhone]: "Phone number on its website",
  [FACT.webCompanyNumber]: "Company number on its website",
  [FACT.webCompanyNameMatch]: "Company name on its website",
  [FACT.webPostcodeMatch]: "Registered postcode on its website",
  [FACT.webLenderOrBroker]: "Is itself a lender or finance broker",
  [FACT.webOpeningLine]: "Opening line for the call",
  [FACT.webUnreadSite]: "Likely website (not read)",
  [FACT.callable]: "Phone number found",
  [FACT.sizeBasis]: "How we judged its size",
};

/** A link we are willing to show: http or https only, so a saved "javascript:" address can never become a link. */
export function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const yesNo = (value: unknown, yes: string, no: string) =>
  value === true ? yes : value === false ? no : String(value);

/** People are shown by name and role only. Nothing else about them is ever shown. */
function people(value: unknown, second: "role" | "kind"): ReactNode {
  if (!Array.isArray(value) || value.length === 0) return "none listed";
  return (
    <ul className="list-disc pl-5">
      {value.filter(isRecord).map((person, index) => (
        <li key={index}>
          {String(person.name ?? "")}
          {person[second]
            ? `, ${String(person[second]).replaceAll("-", " ").replaceAll("_", " ")}`
            : ""}
        </li>
      ))}
    </ul>
  );
}

function factValue(fact: FactRow): ReactNode {
  const value = fact.value;
  switch (fact.key) {
    case FACT.estClientsInSectors: {
      if (!isRecord(value)) return String(value);
      const bySector = isRecord(value.bySector)
        ? Object.entries(value.bySector).filter(([, n]) => typeof n === "number" && n > 0)
        : [];
      return (
        <>
          <span className="font-medium tabular-nums">{String(value.total)}</span>
          {bySector.length > 0 ? (
            <p className="mt-0.5 text-sm font-normal text-stone-700">
              {bySector
                .sort((a, b) => Number(b[1]) - Number(a[1]))
                .map(([sector, n]) => `${SECTOR_LABEL[sector as SectorId] ?? sector} ${String(n)}`)
                .join(" \u00b7 ")}
            </p>
          ) : null}
        </>
      );
    }
    case FACT.estClients:
      return <span className="font-medium tabular-nums">{String(value)}</span>;
    case FACT.webAccountantCount:
      // A count we made from a list of people is worded as an estimate, never as a proven number.
      return (
        <span className="font-medium tabular-nums">
          {typeof value === "number" ? countWords(value, fact.is_estimate) : String(value)}
        </span>
      );
    case FACT.sharedOffice:
      if (!isRecord(value)) return String(value);
      return value.shared === true
        ? `Yes: ${String(value.companiesAtAddress)} companies use this address, so they are not counted as clients`
        : `No: ${String(value.companiesAtAddress)} companies at this address`;
    case FACT.chStatus:
      return isRecord(value)
        ? `${String(value.status)}${value.type ? ` (${String(value.type)})` : ""}`
        : String(value);
    case FACT.chIncorporatedOn:
      return typeof value === "string" ? formatDay(value) : String(value);
    case FACT.chSicCodes:
      return Array.isArray(value) ? value.map(String).join(", ") : String(value);
    case FACT.chOwners:
      return people(value, "kind");
    case FACT.chOfficers:
      return people(value, "role");
    case FACT.webUrl:
      return typeof value === "string" ? value : String(value);
    case FACT.webIsPractice:
      return yesNo(value, "Yes, the website says so", "The website does not say so");
    case FACT.webSectors:
      if (!Array.isArray(value) || value.length === 0) return "none named";
      return (
        // The exact words for each sector are in the source column.
        value
          .filter(isRecord)
          .map((item) => SECTOR_LABEL[item.sector as SectorId] ?? String(item.sector))
          .join(", ")
      );
    case FACT.webFinanceOffer:
      // Never "has none": we only know what the website shows.
      return yesNo(
        value,
        "A finance offer was found on the website",
        "No finance offer found on the website",
      );
    case FACT.webLenderOrBroker:
      return yesNo(
        value,
        "Yes, its website says it lends or brokers finance itself",
        "No sign of this on its website",
      );
    case FACT.webNationalChain:
      return yesNo(value, "Yes", "No sign of a national chain on the website");
    case FACT.sizeBasis: {
      const v = value as Partial<SizeBasis> | null;
      if (
        (v?.basis === "website" || v?.basis === "companies_house_directors") &&
        typeof v.count === "number"
      ) {
        return sizeBasisWords(v as SizeBasis);
      }
      return "not found";
    }
    default:
      return typeof value === "string" || typeof value === "number"
        ? String(value)
        : JSON.stringify(value);
  }
}

/** What a counted or worked-out fact was made from. Shown in the source column, above the link. */
const DERIVED_FROM: Partial<Record<FactKey, string>> = {
  [FACT.estClientsInSectors]:
    "Counted by us: active companies registered at this firm's address, by their business type codes.",
  [FACT.estClients]: "Counted by us: active companies registered at this firm's address.",
  [FACT.sharedOffice]: "Counted by us: how many companies are registered at this address.",
  [FACT.sizeBasis]:
    "Worked out by us: the head count on its website, or else its active officers on Companies House.",
};

const GROUPS: { title: string; keys: FactKey[] }[] = [
  { title: "Clients", keys: [FACT.estClientsInSectors, FACT.estClients, FACT.sharedOffice] },
  {
    title: "Company",
    keys: [
      FACT.chStatus,
      FACT.chIncorporatedOn,
      FACT.chSicCodes,
      FACT.chOfficers,
      FACT.chOwners,
      FACT.sizeBasis,
    ],
  },
  {
    title: "From its website",
    keys: [
      FACT.webIsPractice,
      FACT.webSectors,
      FACT.webFinanceOffer,
      FACT.webLenderOrBroker,
      FACT.webBody,
      FACT.webAccountantCount,
      FACT.webNationalChain,
      FACT.webPracticeName,
      FACT.webCompanyNumber,
      FACT.webCompanyNameMatch,
      FACT.webPostcodeMatch,
      FACT.webOpeningLine,
    ],
  },
];

const CARD = "rounded-card border border-line-soft bg-surface px-5 py-4";
const COLS = "md:grid md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] md:gap-x-8";

/** One section of the Prep tab: its own card with a heading, so the sections are told apart at a glance. */
function PrepGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={`${CARD} mt-3`}>
      <h2 className="font-display text-base font-bold text-ink">{title}</h2>
      <div className="mt-1 divide-y divide-line-soft">{children}</div>
    </section>
  );
}

/** One fact: what we know on the left, where it came from on the right (below it on a narrow screen). */
export function PrepRow({
  label,
  estimate,
  children,
  source,
}: {
  label?: string;
  estimate?: boolean;
  children: ReactNode;
  source: ReactNode;
}) {
  return (
    <div className={`py-2.5 last:pb-0 ${COLS}`}>
      <div>
        {/* The label is small and quiet; the value under it is what the eye should land on. */}
        {label ? (
          <p className="text-xs text-ink-soft">
            {label}
            {estimate ? (
              <span className="ml-2 rounded border border-amber-300 bg-amber-50 px-1.5 py-px text-[11px] font-medium text-amber-950">
                estimate
              </span>
            ) : null}
          </p>
        ) : null}
        <div className="mt-0.5 text-[15px] leading-snug font-medium text-ink">{children}</div>
      </div>
      <div className="mt-1.5 text-xs leading-[18px] text-stone-600 md:mt-0">
        <span className="sr-only">Source: </span>
        {source}
      </div>
    </div>
  );
}

/** The source column of a saved fact: what it was made from (when counted), the link, the date read and the exact words. */
export function FactSourceCell({ fact, firmId }: { fact: FactRow; firmId: string }) {
  const href = safeUrl(fact.source_url);
  const name = SOURCE_NAME[fact.source] ?? fact.source;
  const sectorQuotes =
    fact.key === FACT.webSectors && Array.isArray(fact.value)
      ? fact.value.filter(isRecord).filter((item) => item.quote)
      : [];
  return (
    <>
      {DERIVED_FROM[fact.key] ? <p>{DERIVED_FROM[fact.key]}</p> : null}
      <p>
        {href ? (
          <SourceLink href={href} firmId={firmId} factKey={fact.key} source={fact.source}>
            {name}
          </SourceLink>
        ) : (
          name
        )}
        , read {formatDay(fact.fetched_at)}
      </p>
      {sectorQuotes.map((item, index) => (
        <ClampQuote
          key={index}
          text={String(item.quote)}
          about={SECTOR_LABEL[item.sector as SectorId] ?? String(item.sector)}
        />
      ))}
      {fact.source === "website" && fact.quote && fact.key !== FACT.webSectors ? (
        <ClampQuote text={fact.quote} />
      ) : null}
    </>
  );
}

type Website = { origin: string; readAt: string; pages: number };

/** The website rows: the pages we read ourselves, and a likely site we could not read. */
function WebsiteRows({
  website,
  firmId,
  unread,
}: {
  website: Website | null;
  firmId: string;
  unread?: FactRow;
}) {
  const href = safeUrl(website?.origin);
  const likely =
    unread?.status === "found" && typeof unread.value === "string" ? safeUrl(unread.value) : null;
  return (
    <>
      <PrepRow
        label="Website"
        source={
          website && href ? (
            <p>
              Read by us on {formatDay(website.readAt)}, {website.pages}{" "}
              {website.pages === 1 ? "page" : "pages"}. The facts under &quot;From its website&quot;
              come from these pages.
            </p>
          ) : (
            <p>No page of a website was read, so nothing below comes from one.</p>
          )
        }
      >
        {website && href ? (
          <SourceLink href={href} firmId={firmId} factKey={FACT.webUrl} source="website">
            {new URL(href).host}
          </SourceLink>
        ) : (
          <span className="font-normal text-stone-600">No website read</span>
        )}
      </PrepRow>
      {/* A site we found but could not read. It is a lead to check by hand, never a confirmed website. */}
      {likely && unread ? (
        <PrepRow
          label={FACT_LABEL[FACT.webUnreadSite]}
          source={
            <p>Found by web search on {formatDay(unread.fetched_at)}. Nothing on it was read.</p>
          }
        >
          <SourceLink
            href={likely}
            firmId={firmId}
            factKey={FACT.webUnreadSite}
            source="web_search"
          >
            {new URL(likely).host}
          </SourceLink>
          <p className="mt-0.5 text-sm font-normal text-stone-700">
            This site blocks automated readers, so we could not confirm it belongs to this firm.
            Open it and check the address before using its phone number.
          </p>
        </PrepRow>
      ) : null}
    </>
  );
}

/**
 * The Prep tab: every fact on the left with its source, date and exact words on the right.
 * `contact` holds the phone rows, which the page builds (one of them is loaded live).
 */
export function PrepTable({
  facts,
  firmId,
  onCompaniesHouse,
  website,
  reason,
  contact,
}: {
  facts: FactRow[];
  firmId: string;
  onCompaniesHouse: boolean;
  website: Website | null;
  reason: string | null;
  contact: ReactNode;
}) {
  const byKey = new Map(facts.map((fact) => [fact.key, fact]));
  return (
    <div className="max-w-6xl text-sm">
      {/* Stays at the top of the scrolling panel (-top-4 takes back the panel's top padding). Its side padding matches the cards, so the columns line up. */}
      <div
        aria-hidden="true"
        className={`sticky top-0 z-10 hidden border-b desk:-top-4 border-line bg-page px-[21px] pt-1 pb-2 text-[11px] font-bold tracking-[0.08em] text-ink-soft uppercase ${COLS}`}
      >
        <span>What we know</span>
        <span>Source</span>
      </div>
      {reason ? (
        <PrepGroup title="Why this firm">
          <PrepRow
            source={
              <p>
                Put together by us from the facts below, with the list rules in use when the list
                was made.
              </p>
            }
          >
            {reason}
          </PrepRow>
        </PrepGroup>
      ) : null}
      <PrepGroup title="Contact">
        {contact}
        <WebsiteRows website={website} firmId={firmId} unread={byKey.get(FACT.webUnreadSite)} />
      </PrepGroup>
      {GROUPS.map((group) => {
        let estimateNoteDone = false;
        const rows = group.keys.flatMap((key) => {
          const fact = byKey.get(key);
          if (!fact && !onCompaniesHouse && key.startsWith("ch.")) return [];
          // A found fact with no usable source link is not shown as a fact.
          const usable = fact && fact.status === "found" && safeUrl(fact.source_url);
          // When no page of the website was read, the website facts are left out: the Website row says why.
          if (!usable && !website && key.startsWith("web.")) return [];
          // Said once, in the first estimate row of the section.
          const estimateNote = usable && key.startsWith("estimate.") && !estimateNoteDone;
          if (estimateNote) estimateNoteDone = true;
          return [
            <PrepRow
              key={key}
              label={FACT_LABEL[key]}
              estimate={fact?.is_estimate || key.startsWith("estimate.")}
              source={
                usable && fact ? (
                  <>
                    <FactSourceCell fact={fact} firmId={firmId} />
                    {estimateNote ? (
                      <p className="mt-1">
                        Estimates are counted from public addresses and are not exact.
                      </p>
                    ) : null}
                  </>
                ) : (
                  <p>
                    {fact
                      ? `Looked for on ${formatDay(fact.fetched_at)}, nothing found.`
                      : "Not looked for yet."}
                  </p>
                )
              }
            >
              {usable && fact ? (
                factValue(fact)
              ) : (
                <span className="font-normal text-stone-600">
                  {key === FACT.estClientsInSectors || key === FACT.estClients
                    ? "no estimate"
                    : "not found"}
                </span>
              )}
            </PrepRow>,
          ];
        });
        return rows.length > 0 ? (
          <PrepGroup key={group.title} title={group.title}>
            {rows}
          </PrepGroup>
        ) : null;
      })}
    </div>
  );
}
