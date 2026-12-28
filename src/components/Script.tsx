import type { Doubt } from "@/lib/contracts";
import { FACT } from "@/lib/facts";
import { safeUrl } from "./Facts";
import { fillPlaceholders, type Fill } from "./fill";
import { NO_FILL, stepLabel, type Step } from "./script-text";
import { CopyScriptButton } from "./CopyButton";
import { SourceLink, TrackedDetails } from "./Tracking";
import type { ReactNode } from "react";
import { h2, link } from "./ui";

/** Text with its gaps filled in. A gap we could not fill is highlighted, so it is not missed while talking. */
export function Filled({ text, fill }: { text: string; fill: Fill }) {
  return (
    <>
      {fillPlaceholders(text, fill).map((piece, index) =>
        piece.kind === "text" ? (
          piece.text
        ) : (
          <mark key={index} className="rounded bg-amber-100 px-1 font-semibold text-amber-950">
            {piece.label}
          </mark>
        ),
      )}
    </>
  );
}

/**
 * The lines of one step: the words to say stand out, the instruction is small and marked.
 * Reading only the tinted lines from top to bottom gives the whole call.
 */
function StepLines({
  step,
  fill,
  quiet = false,
  compact = false,
  under = null,
}: {
  step: Step;
  fill: Fill;
  quiet?: boolean;
  compact?: boolean;
  under?: ReactNode;
}) {
  const spoken = quiet
    ? `border-l-[3px] border-stone-300 font-medium text-ink ${compact ? "px-2 text-[12.5px] leading-snug" : "px-3 py-0.5 text-sm leading-snug"}`
    : `rounded-r-md border-l-[3px] border-lime bg-mint font-medium text-ink ${compact ? "px-2 py-0.5 text-[12.5px] leading-snug" : "px-3 py-1.5 text-[15px] leading-snug"}`;
  return (
    <div className={compact ? "mt-0.5 space-y-0.5" : "mt-1 space-y-1"}>
      {step.say.map((line, index) => (
        <p key={index} className={spoken}>
          <span className="sr-only">Say: </span>
          <Filled text={line} fill={fill} />
        </p>
      ))}
      {under}
      {step.instruction ? (
        <p className={`text-ink-soft italic ${compact ? "pl-2 text-[11px]" : "pl-3 text-xs"}`}>
          <span className="mr-1.5 text-[10px] font-bold tracking-[0.08em] uppercase not-italic">
            Do
          </span>
          <Filled text={step.instruction} fill={fill} />
        </p>
      ) : null}
    </div>
  );
}

/** The sentence to open the call with, the quote it was written from, and where that quote is. */
export type OpeningLineView = {
  line: string;
  quote: string;
  sourceUrl: string;
  firmId: string;
  scriptVersion: number;
};

/**
 * "Opening line": one sentence written from the firm's own website, with the exact words it rests
 * on beneath it and a link to the page. Shown only when a line is saved; otherwise nothing.
 */
export function OpeningLineBlock({ opening }: { opening: OpeningLineView }) {
  const source = safeUrl(opening.sourceUrl);
  return (
    <div data-opening-line className="mb-2 rounded-md border border-line-soft bg-surface px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 className="text-xs font-semibold text-ink-soft">Opening line</h3>
        <CopyScriptButton
          text={opening.line}
          firmId={opening.firmId}
          scriptVersion={opening.scriptVersion}
          label="Copy opening line"
          small
        />
      </div>
      <p className="mt-1 rounded-r-md border-l-[3px] border-lime bg-mint px-3 py-1.5 text-[15px] leading-snug font-medium text-ink">
        <span className="sr-only">Say: </span>
        {opening.line}
      </p>
      <p className="mt-1.5 text-xs leading-snug text-ink-soft">
        From their site: &ldquo;{opening.quote}&rdquo;
        {source ? (
          <>
            {" "}
            <SourceLink
              href={source}
              firmId={opening.firmId}
              factKey={FACT.webOpeningLine}
              source="website"
            >
              {new URL(source).hostname}
            </SourceLink>
          </>
        ) : null}
      </p>
    </div>
  );
}

/** The answer to "may I take commission?", which depends on the firm's professional body. */
export type CommissionRule = { bodyName: string | null; note: string; sourceUrl?: string | null };

const COMMISSION_ID = "commission_allowed";

/**
 * The call script as one list, in the order the call sheet gives it, then the likely doubts.
 * Steps are told apart by their id, never by their title. `firmId` switches on usage counting for opened doubts.
 */
export function ScriptPanel({
  steps,
  doubts,
  version,
  firmId,
  fill = NO_FILL,
  commission,
  numbered = true,
  heading = true,
  compact = false,
  under,
  mark,
  extra,
  opening,
  openingAtFirstStep = false,
}: {
  /** The firm's opening line. Absent when the firm has none: the script is then shown as it is. */
  opening?: OpeningLineView | null;
  /** True on the call page: the block sits inside the first step, where the call starts. Otherwise above the script. */
  openingAtFirstStep?: boolean;
  steps: Step[];
  doubts: Doubt[];
  version: number | null;
  firmId?: string;
  fill?: Fill;
  commission?: CommissionRule | null;
  /** False on the Script page: there the steps go by title, because a firm's own call sheet numbers them differently. */
  numbered?: boolean;
  heading?: boolean;
  /** A reference copy beside something else: small type, tight spacing, steps only (no doubts). */
  compact?: boolean;
  /** Step id to something shown directly under that step's spoken lines, e.g. the buttons for an answer given at that step. */
  under?: Record<string, ReactNode>;
  /** Step id to a small marker shown beside the step's name, e.g. the number of a suggestion that would add to it. */
  mark?: Record<string, ReactNode>;
  /** List items shown after the last step, e.g. a suggested new step. */
  extra?: ReactNode;
}) {
  const label = (step: Step) => (numbered ? stepLabel(step) : (step.when ?? step.title));
  const commissionSource = safeUrl(commission?.sourceUrl);
  // The script's own commission doubt is general. For a firm it comes first, with the answer for that firm's body.
  const general = doubts.find((doubt) => doubt.id === COMMISSION_ID);
  const allDoubts: (Doubt & { open?: boolean })[] = commission?.note
    ? [
        {
          id: COMMISSION_ID,
          doubt: general?.doubt ?? "Am I allowed to take commission?",
          answer: `${commission.bodyName ? `Professional body: ${commission.bodyName}. ` : ""}${commission.note}`,
          sourceUrl: commissionSource ?? general?.sourceUrl,
          // Open only when we know the body, so the answer can name it.
          open: !!commission.bodyName,
        },
        ...doubts.filter((doubt) => doubt.id !== COMMISSION_ID),
      ]
    : doubts;
  const firstStepId = steps.find((step) => !step.branch)?.id;
  const openingBlock = opening && !compact ? <OpeningLineBlock opening={opening} /> : null;
  return (
    <div className={compact ? "text-xs" : "space-y-5 text-sm"}>
      <div>
        {openingAtFirstStep && firstStepId ? null : openingBlock}
        {heading ? (
          <h3 className={h2}>Call script{version !== null ? `, version ${version}` : ""}</h3>
        ) : null}
        <ol className={`${heading ? "mt-2" : ""} ${compact ? "space-y-1.5" : "space-y-2.5"}`}>
          {steps.map((step) =>
            step.branch ? (
              // A side branch (someone else answers): set apart, not one of the numbered steps.
              <li
                key={step.id}
                data-step={step.id}
                className={`rounded-md border border-dashed border-line bg-stone-50 ${compact ? "px-2 py-1" : "px-2.5 py-2"}`}
              >
                <span className="text-xs font-semibold text-ink-soft">
                  {label(step)}
                  {mark?.[step.id]}
                </span>
                <StepLines step={step} fill={fill} quiet compact={compact} />
              </li>
            ) : (
              // A step that waits for an answer (it holds a data-current element) is shown as the current one.
              <li
                key={step.id}
                data-step={step.id}
                className={`has-[[data-current]]:rounded-md has-[[data-current]]:bg-amber-50 has-[[data-current]]:outline-2 has-[[data-current]]:outline-offset-4 has-[[data-current]]:outline-amber-500`}
              >
                <span className="text-xs font-semibold text-ink-soft">
                  {label(step)}
                  {mark?.[step.id]}
                  {step.id === "offer" && commission?.note ? (
                    <span className="ml-2 font-normal">(commission rules: see doubts)</span>
                  ) : null}
                </span>
                {openingAtFirstStep && step.id === firstStepId && openingBlock ? (
                  <div className="mt-1">{openingBlock}</div>
                ) : null}
                <StepLines step={step} fill={fill} compact={compact} under={under?.[step.id]} />
              </li>
            ),
          )}
          {extra}
        </ol>
      </div>
      {compact ? null : (
        <div>
          <h3 className={h2}>Likely doubts</h3>
          <div className="mt-2 divide-y divide-stone-100 rounded-md border border-stone-200">
            {allDoubts.map((doubt) => {
              const source = safeUrl(doubt.sourceUrl);
              const body = (
                <div className="mt-1 space-y-1 text-stone-800">
                  <p className="whitespace-pre-line">{doubt.answer}</p>
                  {doubt.needsCapzy ? (
                    <p className="font-medium text-amber-900">
                      Capzy must answer this. Do not guess.
                    </p>
                  ) : null}
                  {source ? (
                    <p className="text-xs text-stone-600">
                      Source:{" "}
                      <a href={source} target="_blank" rel="noopener noreferrer" className={link}>
                        {new URL(source).hostname}
                      </a>
                    </p>
                  ) : null}
                </div>
              );
              return firmId && !doubt.open ? (
                <TrackedDetails
                  key={doubt.id}
                  className="px-3 py-2"
                  summary={doubt.doubt}
                  onOpen={{
                    event: "doubt_opened",
                    props: { firm_id: firmId, doubt_id: doubt.id, script_version: version ?? 0 },
                  }}
                >
                  {body}
                </TrackedDetails>
              ) : (
                <details key={doubt.id} open={doubt.open} className="px-3 py-2">
                  <summary className="font-medium text-stone-900">{doubt.doubt}</summary>
                  {body}
                </details>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
