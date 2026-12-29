import { AppLink as Link } from "@/components/AppLink";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { CallForm, ReportWrong } from "@/components/CallForms";
import { CopyScriptButton } from "@/components/CopyButton";
import { FactSourceCell, PrepRow, PrepTable, safeUrl } from "@/components/Facts";
import type { Fill } from "@/components/fill";
import { ScriptPanel } from "@/components/Script";
import { FirmPageSkeleton } from "@/components/Skeleton";
import { scriptAsText, withOpeningLine } from "@/components/script-text";
import { ownBlock, phoneDigits, phonesToShow } from "@/components/firm-call";
import { InfoTip } from "@/components/InfoTip";
import { Tabs } from "@/components/Tabs";
import { practiceStatusText, sisterBlock } from "@/components/practice";
import { SourceLink, TrackOnMount } from "@/components/Tracking";
import { displayName, personName } from "@/components/names";
import { phoneSearchUrl } from "@/components/number-needed";
import {
  CALL_TONE,
  PILL_TONE,
  STATUS_TONE,
  btnPrimary,
  card,
  errorBox,
  h1,
  h2,
  link,
  noteBox,
  pill,
} from "@/components/ui";
import { requireActor } from "@/lib/auth/server";
import type { ScriptVersionView } from "@/lib/contracts";
import { FACT, SECTOR_LABEL, type SectorId } from "@/lib/facts";
import {
  assembleScript,
  callSheet,
  currentScript,
  ensureSeed,
  type CallSheetWithScript,
} from "@/lib/playbook";
import { firstNameOf } from "@/lib/playbook/sheet";
import { getFirmPage } from "@/lib/queries/firms";
import { getPracticeState } from "@/lib/queries/practice";
import { practicePlaceId } from "@/lib/search";
import { freshPlace } from "@/lib/sources/google-places";
import { CALL_LABEL, SIZE_LABEL, UUID, formatDayTime } from "@/lib/queries/format";

type Props = { params: Promise<{ firmId: string }> };

export default function FirmPage({ params }: Props) {
  return (
    <Suspense fallback={<FirmPageSkeleton />}>
      <Firm params={params} />
    </Suspense>
  );
}

async function Firm({ params }: Props) {
  const actor = await requireActor();
  const { firmId } = await params;
  if (!UUID.test(firmId)) notFound();
  // Everything the page needs is asked for at the same time, not one after another.
  // The call sheet, the practice state and the practice's Google listing are extras: if one fails, the facts are still shown.
  const [data, prep, practice, practicePlace] = await Promise.all([
    getFirmPage(firmId),
    (async (): Promise<{
      sheet: CallSheetWithScript | null;
      script: ScriptVersionView | null;
      error: string | null;
    }> => {
      try {
        await ensureSeed();
        const [sheet, script] = await Promise.all([callSheet(firmId), currentScript()]);
        return { sheet, script, error: null };
      } catch (error) {
        return {
          sheet: null,
          script: null,
          error: error instanceof Error ? error.message : "unknown error",
        };
      }
    })(),
    // One practice, one call: what the database knows about the sister companies, read before anyone presses Call.
    getPracticeState(firmId).catch(() => null), // the press on Call is still checked by the database
    practicePlaceId(firmId).catch(() => null), // the phone from Google is an extra: the page works without it
  ]);
  if (!data) notFound();
  const { sheet, script, error: prepError } = prep;

  const { firm, status } = data;
  const sister = sisterBlock(practice, firm.id, status.statusKey === "reserved" || !!data.openCall);
  // The sister company that speaks for the practice: the one with the latest change, else the one in the list.
  const sisterFirm =
    practice && practice.firmId !== firm.id && practice.name
      ? { firmId: practice.firmId, name: practice.name, statusText: practiceStatusText(practice) }
      : data.samePracticeAs
        ? { ...data.samePracticeAs, statusText: practice ? practiceStatusText(practice) : null }
        : null;
  // The Google listing may be held by another company of the same practice.
  const placeId = firm.googlePlaceId ?? practicePlace;
  const placeOfPractice = !!placeId && !firm.googlePlaceId;
  // A site that looks like the firm's own but could not be read. Never shown as its confirmed website.
  const unreadFact = data.facts.find(
    (fact) =>
      fact.key === FACT.webUnreadSite && fact.status === "found" && typeof fact.value === "string",
  );
  const unreadSite = safeUrl(unreadFact ? String(unreadFact.value) : null);
  const onCompaniesHouse = !!firm.companyNumber;
  const phoneFact = data.facts.find(
    (fact) =>
      fact.key === FACT.webPhone &&
      fact.status === "found" &&
      typeof fact.value === "string" &&
      safeUrl(fact.source_url),
  );
  const webPhone = phoneFact ? String(phoneFact.value) : null;
  const clientsFact = data.facts.find(
    (fact) =>
      fact.key === FACT.estClientsInSectors && fact.status === "found" && safeUrl(fact.source_url),
  );
  const clientsValue =
    clientsFact && typeof clientsFact.value === "object" && clientsFact.value !== null
      ? (clientsFact.value as { total?: unknown; bySector?: unknown })
      : null;
  const clients = typeof clientsValue?.total === "number" ? clientsValue.total : null;
  const topSectors = Object.entries(
    typeof clientsValue?.bySector === "object" && clientsValue.bySector !== null
      ? clientsValue.bySector
      : {},
  )
    .filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  const saysSectors = (sheet?.sectorsOnWebsite ?? []).map((sector) =>
    SECTOR_LABEL[sector].toLowerCase(),
  );
  // Loaded once for this page view, and used by both the Call tab and the Prep tab.
  const listing = placeId ? googleListing(placeId) : null;
  const isDemo = data.listPlace?.isDemo ?? false;

  const blocked = ownBlock(firm.callLabel, status.raw);
  const myOpenCall = data.openCall && data.openCall.actor === actor.name ? data.openCall : null;

  // People are shown only with the link they came from.
  const askFor = (sheet?.askFor ?? []).flatMap((person) => {
    const href = safeUrl(person.sourceUrl);
    return href ? [{ ...person, href }] : [];
  });
  // The gaps of the script, filled with what we know.
  const fill: Fill = {
    theirName: askFor[0] ? firstNameOf(askFor[0].name) : null,
    myName: actor.displayName,
    reason: sheet?.openingReason ?? null,
  };
  const searchUrl = phoneSearchUrl(firm.name, data.places[0]);
  const noPhone = (
    <div className="space-y-1">
      <p className="font-semibold">No phone number found.</p>
      {unreadSite ? (
        <p className="flex flex-wrap items-center gap-x-1">
          Likely website, not read by us:
          <a href={unreadSite} target="_blank" rel="noopener noreferrer" className={link}>
            {new URL(unreadSite).host}
          </a>
          <InfoTip about="this website" text={UNREAD_SITE_NOTE} />
        </p>
      ) : null}
      <p>
        <a href={searchUrl} target="_blank" rel="noopener noreferrer" className={link}>
          Search the web for this firm
        </a>
      </p>
    </div>
  );
  // The script as one list for this firm. Without the call sheet it is put together with nothing known about the firm.
  const steps =
    sheet?.script.steps ??
    (script
      ? assembleScript(script.content, { askForNames: [], askOnCall: [], version: script.version })
          .steps
      : []);
  const tags = sheet?.tags ?? [];
  // Below 1024px each block of the panel gets a little more room around its dividing line. A large screen is unchanged.
  const part = "py-3 first:pt-0 last:pb-0 max-lg:py-4 max-lg:first:pt-0 max-lg:last:pb-0";
  const name = displayName(firm.name);
  const found =
    data.facts.filter(
      (fact) =>
        fact.status === "found" &&
        fact.key !== FACT.webUnreadSite &&
        fact.key !== FACT.callable &&
        safeUrl(fact.source_url),
    ).length + (data.website ? 1 : 0);

  return (
    <div className="fill-page space-y-3 desk:flex desk:h-full desk:min-h-0 desk:flex-col">
      <TrackOnMount
        event="firm_opened"
        props={{
          firm_id: firm.id,
          list_position: data.listPlace?.position ?? null,
          is_demo: isDemo,
        }}
      />

      {/* Below 1024px: the Back row, a clear gap, the name, then the tags as one group. From 1024px the name and the tags share a line, as before. */}
      <header className="space-y-2 max-lg:space-y-3 desk:flex-none">
        <div className="flex items-center justify-between gap-4 text-xs max-lg:pb-1">
          <Link
            href={data.listPlace ? `/?city=${encodeURIComponent(data.listPlace.cityKey)}` : "/"}
            className="font-semibold text-ink-soft underline underline-offset-2 hover:text-ink"
          >
            <span aria-hidden="true">&larr; </span>Back to the list
          </Link>
          <div className="flex items-center gap-4">
            <ReportWrong firmId={firm.id} isDemo={isDemo} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 max-lg:flex-col max-lg:flex-nowrap max-lg:items-stretch max-lg:gap-y-2.5">
          <h1 className={`${h1} max-lg:text-balance`}>{name}</h1>
          {/* From 1024px the list is not a box of its own: its tags sit in the line of the name. */}
          <ul
            aria-label="About this firm"
            className="contents max-lg:flex max-lg:flex-wrap max-lg:items-center max-lg:gap-1.5"
          >
            <li className={`${pill} ${PILL_TONE.neutral}`}>
              {SIZE_LABEL[firm.sizeLabel] ?? firm.sizeLabel}
            </li>
            <li
              className={`${pill} ${PILL_TONE[STATUS_TONE[status.statusKey] ?? "neutral"]} ${TAG_WRAPS}`}
            >
              {status.detail}
            </li>
            <li className={`${pill} ${PILL_TONE[CALL_TONE[firm.callLabel] ?? "neutral"]}`}>
              Call label: {CALL_LABEL[firm.callLabel] ?? firm.callLabel}
            </li>
            {data.places.length > 0 ? (
              <li className={`text-[13px] text-ink-soft ${OFFICE_TAG}`}>
                {onCompaniesHouse ? "Office" : "Area"}: {data.places.join(", ")}
              </li>
            ) : null}
          </ul>
        </div>
        {!onCompaniesHouse ? (
          <p className={noteBox}>
            Not found on Companies House, may be a sole trader. Only the area is shown.
          </p>
        ) : null}
        {/* A firm already named as the same practice is not also listed as a possible duplicate. */}
        {data.possibleDuplicates
          .filter((duplicate) => duplicate.firmId !== sisterFirm?.firmId)
          .map((duplicate) => (
            <p key={duplicate.firmId} className={noteBox}>
              Possible duplicate of{" "}
              <Link href={`/firms/${duplicate.firmId}`} className={link}>
                {displayName(duplicate.name)}
              </Link>
              {duplicate.matchedOn.length > 0
                ? ` (same ${duplicate.matchedOn.join(", ").replaceAll("_", " ")})`
                : ""}
              . Check before you call.
            </p>
          ))}
        {sisterFirm ? (
          <p className={noteBox}>
            Same practice as{" "}
            <Link href={`/firms/${sisterFirm.firmId}`} className={link}>
              {displayName(sisterFirm.name)}
            </Link>
            : one call covers both.
            {sisterFirm.statusText
              ? ` Status: ${sisterFirm.statusText}.`
              : " Status and history are on that firm."}
          </p>
        ) : null}
        {prepError ? (
          <p role="alert" className={errorBox}>
            The call sheet could not be prepared: {prepError}. The saved facts are shown below.
          </p>
        ) : null}
      </header>

      <Tabs
        label="Firm"
        tabs={[
          {
            id: "call",
            label: "Call",
            ownScroll: true,
            content: (
              <div className="grid items-start gap-4 desk:h-full desk:min-h-0 desk:grid-cols-2 desk:grid-rows-[minmax(0,1fr)]">
                {/* The working column: number, person, reason, then the button. */}
                <section
                  aria-labelledby="call"
                  className={`${card} text-sm desk:flex desk:max-h-full desk:min-h-0 desk:flex-col desk:p-0`}
                >
                  {/* This part scrolls on a large screen; the tick box and the Call button below it stay in view. */}
                  <div
                    role="group"
                    aria-label="Number, who to ask for and why"
                    tabIndex={0}
                    className="relative divide-y divide-line-soft desk:min-h-0 desk:overflow-y-auto desk:px-5 desk:pt-5 desk:pb-3"
                  >
                    <div className={`${part} space-y-2.5 max-lg:space-y-3`}>
                      <h2 id="call" className="sr-only">
                        Call
                      </h2>
                      {/* Numbers only. Where each one came from is in the Prep tab. */}
                      {listing ? (
                        <Suspense
                          fallback={
                            webPhone ? (
                              <PhoneLine phone={webPhone} />
                            ) : (
                              <p className="text-xs text-ink-soft">Loading the number</p>
                            )
                          }
                        >
                          <CallPhones listing={listing} webPhone={webPhone} fallback={noPhone} />
                        </Suspense>
                      ) : webPhone ? (
                        <PhoneLine phone={webPhone} />
                      ) : (
                        noPhone
                      )}

                      <div>
                        <h3 className={`${LABEL} flex items-center gap-1`}>
                          Ask for
                          {askFor.length > 0 && sheet?.askForNote ? (
                            <InfoTip about="who to ask for" text={sheet.askForNote} />
                          ) : null}
                        </h3>
                        {askFor.length > 0 ? (
                          <ul className="mt-1 space-y-1 max-lg:mt-1.5 max-lg:space-y-1.5">
                            {askFor.map((person, index) => (
                              <li
                                key={`${person.name}-${person.role}`}
                                className="flex flex-wrap items-center gap-x-2 max-lg:gap-y-1"
                              >
                                <span
                                  className={
                                    index === 0 ? "text-base font-semibold" : "font-medium"
                                  }
                                >
                                  {personName(person.name)}
                                </span>
                                <span className="rounded-full bg-stone-100 px-2 py-px text-[11px] font-semibold text-ink-soft">
                                  {person.role}
                                </span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="mt-0.5 text-ink-soft">Nobody found. {sheet?.askForNote}</p>
                        )}
                      </div>
                    </div>

                    {clients !== null || saysSectors.length > 0 || tags.length > 0 ? (
                      <div className={part}>
                        <h3 className={LABEL}>Why this firm</h3>
                        {clients !== null ? (
                          <p className="mt-0.5 flex flex-wrap items-baseline gap-x-2 max-lg:mt-1.5 max-lg:flex-nowrap">
                            <span className="font-display text-2xl font-bold tabular-nums max-lg:flex-none">
                              {clients}
                            </span>
                            <span className="inline-flex items-center gap-1 max-lg:min-w-0">
                              est. clients in Capzy&apos;s sectors
                              <InfoTip
                                about="this estimate"
                                text="An estimate, not a count of real clients: active companies registered at this firm's address that are in Capzy's sectors."
                              />
                            </span>
                          </p>
                        ) : null}
                        {topSectors.length > 0 ? (
                          <ul className="mt-1 flex flex-wrap gap-1.5 max-lg:mt-2">
                            {topSectors.map(([sector, n]) => (
                              <li
                                key={sector}
                                className="rounded-full bg-mint px-2 py-px text-xs font-semibold"
                              >
                                {SECTOR_LABEL[sector as SectorId] ?? sector}{" "}
                                <span className="tabular-nums">{n}</span>
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {tags.length > 0 ? (
                          <ul className="mt-1.5 flex flex-wrap gap-1.5 max-lg:mt-2">
                            {tags.map((tag) => (
                              <li
                                key={tag}
                                className="rounded-full border border-leaf/30 bg-mint px-2 py-px text-xs font-bold text-leaf"
                              >
                                {tag}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {saysSectors.length > 0 ? (
                          <p className="mt-1 max-lg:mt-2">
                            Says it works with: {saysSectors.join(", ")}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <div className="mt-3 border-t border-line-soft pt-3 max-lg:mt-4 max-lg:pt-4 desk:mt-0 desk:flex-none desk:px-5 desk:pb-4">
                    {blocked === "do_not_call" ? (
                      <p className={errorBox}>
                        Do not call: this number is on the official TPS / CTPS lists.
                      </p>
                    ) : blocked === "do_not_contact" ? (
                      <p className={errorBox}>
                        Do not contact: this firm asked us to stop. Blocked for everyone, in every
                        city.
                      </p>
                    ) : blocked === "final" ? (
                      <p className={noteBox}>
                        Marked &quot;{status.statusText}&quot;, so it is not called again from here.
                      </p>
                    ) : sister ? (
                      <p className={sister.code === "do_not_contact" ? errorBox : noteBox}>
                        {sister.text}
                        {sister.otherFirmId && sisterFirm ? (
                          <>
                            {" "}
                            <Link href={`/firms/${sister.otherFirmId}`} className={link}>
                              Open {displayName(sisterFirm.name)}
                            </Link>
                          </>
                        ) : null}
                      </p>
                    ) : data.samePracticeAs ? (
                      <p>
                        Call from{" "}
                        <Link href={`/firms/${data.samePracticeAs.firmId}`} className={link}>
                          {displayName(data.samePracticeAs.name)}
                        </Link>
                        : it is the same practice.
                      </p>
                    ) : myOpenCall ? (
                      <div className="space-y-2">
                        <p className={noteBox}>
                          You started a call on {formatDayTime(myOpenCall.startedAt)}. Its result is
                          not saved yet.
                        </p>
                        <Link href={`/calls/${myOpenCall.id}`} className={btnPrimary}>
                          Continue and save the result
                        </Link>
                      </div>
                    ) : (
                      <CallForm firmId={firm.id} />
                    )}
                  </div>
                </section>

                {/* The script column: what to say, with the opening line already filled in. */}
                {script ? (
                  <section
                    aria-label="Call script and likely doubts"
                    tabIndex={0}
                    className={`${card} space-y-4 relative desk:max-h-full desk:overflow-y-auto`}
                  >
                    <ScriptPanel
                      steps={steps}
                      doubts={script.content.doubts}
                      version={sheet?.script.version ?? script.version}
                      firmId={firm.id}
                      fill={fill}
                      opening={
                        sheet?.openingLine
                          ? {
                              ...sheet.openingLine,
                              firmId: firm.id,
                              scriptVersion: sheet.script.version ?? script.version,
                            }
                          : null
                      }
                      commission={
                        sheet
                          ? {
                              bodyName: sheet.professionalBody.name,
                              note: sheet.professionalBody.note,
                              sourceUrl: sheet.professionalBody.sourceUrl,
                            }
                          : null
                      }
                    />
                    <CopyScriptButton
                      text={scriptAsText(
                        withOpeningLine(steps, sheet?.openingLine?.line).steps,
                        fill,
                      )}
                      firmId={firm.id}
                      scriptVersion={sheet?.script.version ?? script.version}
                    />
                  </section>
                ) : null}
              </div>
            ),
          },
          {
            id: "prep",
            aliases: ["evidence"],
            label: "Prep",
            count: found,
            content: (
              <section aria-labelledby="facts">
                <h2 id="facts" className="sr-only">
                  What we know about this firm, with sources
                </h2>
                <PrepTable
                  facts={data.facts}
                  firmId={firm.id}
                  onCompaniesHouse={onCompaniesHouse}
                  website={data.website}
                  reason={data.listPlace?.reason ?? null}
                  contact={
                    <>
                      {phoneFact && webPhone ? (
                        <PrepRow
                          label="Phone number on its website"
                          source={<FactSourceCell fact={phoneFact} firmId={firm.id} />}
                        >
                          <span className="tabular-nums">{webPhone}</span>
                        </PrepRow>
                      ) : null}
                      {listing ? (
                        <Suspense
                          fallback={
                            <PrepRow
                              label="Phone number on Google Maps"
                              source={<p>Looking on Google Maps</p>}
                            >
                              <span className="font-normal text-stone-600">loading</span>
                            </PrepRow>
                          }
                        >
                          <GooglePhoneRow
                            listing={listing}
                            ofPractice={placeOfPractice}
                            webPhone={webPhone}
                            firmId={firm.id}
                          />
                        </Suspense>
                      ) : !webPhone ? (
                        NO_PHONE_ROW
                      ) : null}
                    </>
                  }
                />
              </section>
            ),
          },
          {
            id: "history",
            label: "History",
            count: data.history.length > 0 ? data.history.length : undefined,
            content: (
              <section aria-labelledby="history" className={`${card} max-w-3xl text-sm`}>
                <h2 id="history" className={h2}>
                  History
                </h2>
                {data.history.length > 0 ? (
                  <ul className="mt-2 space-y-1 max-lg:space-y-2.5">
                    {data.history.map((item, index) => (
                      <li key={index} className="flex flex-wrap items-center gap-x-2">
                        <span>
                          {formatDayTime(item.at)}: {item.text}
                        </span>
                        {item.callId ? (
                          <Link href={`/calls/${item.callId}`} className={`${link} text-[13px]`}>
                            Open the call
                          </Link>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-ink-soft">No calls yet.</p>
                )}
              </section>
            ),
          },
        ]}
      />
    </div>
  );
}

const UNREAD_SITE_NOTE =
  "This site blocks automated readers, so we could not confirm it belongs to this firm. Open it and check the address before using its phone number.";
/** Below 1024px a tag with long words (a call-back date and name) may wrap inside itself, so it never pushes the page sideways. */
const TAG_WRAPS = "max-lg:max-w-full max-lg:rounded-2xl max-lg:whitespace-normal";
/** Below 1024px the office is a tag like the others. From 1024px it is the plain words it always was. */
const OFFICE_TAG = `max-lg:inline-flex max-lg:items-center max-lg:border max-lg:border-line max-lg:bg-surface max-lg:px-2 max-lg:py-[3px] max-lg:text-xs max-lg:leading-4 max-lg:font-bold max-lg:text-ink-faint ${TAG_WRAPS}`;
const LABEL = "text-xs font-bold tracking-[0.08em] text-leaf uppercase";
const PHONE = "font-display text-2xl font-bold tracking-[-0.01em] tabular-nums select-all";

/** Loads the Google listing now, waiting 3 seconds at most. Any problem gives null. Nothing is saved or cached. */
async function googleListing(placeId: string): Listing {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const place = await Promise.race([
      freshPlace(placeId),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 3000);
      }),
    ]);
    return { phone: place?.phone?.trim() || null, mapsUrl: safeUrl(place?.mapsUrl) };
  } catch {
    return { phone: null, mapsUrl: null }; // key missing, Google down or anything else
  } finally {
    clearTimeout(timer);
  }
}

type Listing = Promise<{ phone: string | null; mapsUrl: string | null }>;

/** One number to read, as plain text: the tool never dials. The optional tag says in two words where it is from. */
function PhoneLine({ phone, tag }: { phone: string; tag?: string }) {
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className={PHONE}>{phone}</span>
      {tag ? (
        <span className="rounded-full bg-stone-100 px-2 py-px text-[11px] font-semibold text-ink-soft">
          {tag}
        </span>
      ) : null}
    </p>
  );
}

/**
 * The numbers for the Call tab. The Google number is loaded now for this page only: it is not saved,
 * not cached and not sent to analytics. Slow or failing: only the website number shows.
 */
async function CallPhones({
  listing,
  webPhone,
  fallback,
}: {
  listing: Listing;
  webPhone: string | null;
  fallback: ReactNode;
}) {
  const phones = phonesToShow(webPhone, await listing);
  if (phones.length === 0) return fallback;
  if (phones.length === 1) return <PhoneLine phone={phones[0].phone} />;
  return (
    <div className="space-y-1">
      {phones.map((item) => (
        <PhoneLine key={item.tag} phone={item.phone} tag={item.tag} />
      ))}
    </div>
  );
}

const NO_PHONE_ROW = (
  <PrepRow
    label="Phone number"
    source={<p>Looked on its website and on its Google Maps listing.</p>}
  >
    <span className="font-normal text-stone-600">not found</span>
  </PrepRow>
);

/** The Google number with where it came from, for the Prep tab. Loaded live, never saved. */
async function GooglePhoneRow({
  listing,
  ofPractice,
  webPhone,
  firmId,
}: {
  listing: Listing;
  ofPractice: boolean;
  webPhone: string | null;
  firmId: string;
}) {
  const { phone, mapsUrl } = await listing;
  if (!phone || !mapsUrl) return webPhone ? null : NO_PHONE_ROW;
  return (
    <PrepRow
      label="Phone number on Google Maps"
      source={
        <p>
          <SourceLink href={mapsUrl} firmId={firmId} factKey="google.phone" source="google_places">
            Google Maps
          </SourceLink>
          , {ofPractice ? "the listing of this practice, " : ""}loaded just now (not saved)
        </p>
      }
    >
      <span className="tabular-nums">{phone}</span>
      {webPhone && phoneDigits(webPhone) !== phoneDigits(phone) ? (
        <p className="mt-0.5 text-sm font-normal text-stone-700">
          The website and Google Maps give different numbers. Check which one is the office.
        </p>
      ) : null}
    </PrepRow>
  );
}
