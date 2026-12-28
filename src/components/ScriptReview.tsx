"use client";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type ReactNode } from "react";
import { AppLink as Link } from "@/components/AppLink";
import {
  approveProposalAction,
  promoteApprovedAction,
  rejectProposalAction,
  withdrawApprovalAction,
} from "@/lib/actions/learning";
import { track } from "@/lib/analytics/client";
import type { Doubt } from "@/lib/contracts";
import type { ProposalView } from "@/lib/learning/proposals";
import { undecidedText } from "@/lib/learning/settings";
import { Button } from "./Button";
import { safeUrl } from "./Facts";
import { displayActor } from "@/lib/auth/actor-name";
import { Filled, ScriptPanel } from "./Script";
import { NO_FILL, type Step } from "./script-text";
import {
  approvedMessage,
  countLine,
  decidedLine,
  distinctLines,
  promotedMessage,
  rejectedMessage,
  withdrawnMessage,
} from "./suggestion-lines";
import { card, errorBox, h2, input, label, link, okBox, textarea } from "./ui";

/** The number that ties a card to its place in the script below. */
function Marker({ value, place = false }: { value: number; place?: boolean }) {
  return (
    <span
      className={`inline-flex size-5 flex-none items-center justify-center rounded-full bg-amber-400 text-[11px] leading-none font-bold text-ink ${place ? "ml-2 align-middle" : ""}`}
    >
      {value}
      {place ? <span className="sr-only">: suggestion {value} would be added here</span> : null}
    </span>
  );
}

/**
 * One decision, complete in itself: the doubt, where in the script, the words to add (always editable), and
 * Approve or Reject. Approving is a decision on this one suggestion: the script in use stays as it is until the
 * approved suggestions are promoted. The quotes behind it open in place.
 */
function Decision({
  number,
  proposal,
  stepTitles,
  onDecided,
}: {
  number: number;
  proposal: ProposalView;
  stepTitles: Record<string, string>;
  onDecided: (message: string) => void;
}) {
  const id = useId();
  // Two proposed lines that say the same sentence are offered, and approved, as one.
  const offered = distinctLines(proposal.addedLines, proposal.step.currentLines);
  const [text, setText] = useState(offered.join("\n"));
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const opened = useRef(false);

  // Counted once per suggestion: someone looked at the proof. Only our ids and labels are sent.
  function countOpened() {
    if (opened.current) return;
    opened.current = true;
    track("suggestion_opened", {
      proposal_id: proposal.id,
      doubt_id: proposal.doubtType,
      script_version: proposal.scriptVersion,
      is_simulated: proposal.simulatedOnly,
    });
  }

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  // What is saved must be what is on screen: anything other than the stored proposal is sent as the lead's wording.
  const changed = lines.join("\n") !== proposal.addedLines.join("\n");
  const answerSource = safeUrl(proposal.approvedAnswer?.sourceUrl);
  const quotes = proposal.evidence.length;
  const newStep = proposal.action === "add_step";

  function approve() {
    setError(null);
    start(async () => {
      const result = await approveProposalAction(proposal.id, changed ? lines.join("\n") : null);
      if (!result.ok) return setError(result.message);
      onDecided(approvedMessage(proposal.doubt, result));
    });
  }

  function reject() {
    setError(null);
    start(async () => {
      const result = await rejectProposalAction(proposal.id, reason);
      if (!result.ok) return setError(result.message);
      onDecided(
        result.rejected
          ? rejectedMessage(proposal.doubt)
          : `${displayActor(result.rejectedBy)} rejected this a moment ago. The script did not change.`,
      );
    });
  }

  return (
    <li className={`${card} space-y-3`}>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5">
          <Marker value={number} />
        </span>
        <div>
          <h3 className="text-[15px] leading-snug font-semibold text-ink">
            &ldquo;{proposal.doubt}&rdquo;
          </h3>
          <p className="text-[13px] text-ink-soft">
            {countLine(proposal.countsText, proposal.raisedInVersion, proposal.scriptVersion)}
          </p>
        </div>
      </div>

      <div>
        <p className="text-xs font-semibold text-ink-soft">
          Where:{" "}
          {newStep
            ? `a new step, "${proposal.step.title}", after the last step`
            : `step "${stepTitles[proposal.step.id] ?? proposal.step.title}"`}
        </p>
        {newStep ? null : (
          <div className="mt-1 space-y-1">
            {proposal.step.currentLines.map((line, index) => (
              <p
                key={index}
                className="border-l-[3px] border-stone-300 px-3 py-0.5 text-[13px] leading-snug text-ink-soft"
              >
                <Filled text={line} fill={NO_FILL} />
              </p>
            ))}
          </div>
        )}
      </div>

      <div>
        <label htmlFor={`${id}-text`} className={label}>
          {newStep
            ? "Wording of the new step (you can change it)"
            : "Add after it: wording to add (you can change it)"}
        </label>
        <textarea
          id={`${id}-text`}
          className={`${textarea} text-[15px] leading-snug`}
          rows={Math.max(3, lines.length + 1)}
          maxLength={700}
          placeholder="Only Capzy can answer this doubt. Write the words the salesperson should say, one sentence per line."
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </div>

      {rejecting ? (
        <div>
          <label htmlFor={`${id}-reason`} className={label}>
            Reason for rejecting
          </label>
          <input
            id={`${id}-reason`}
            type="text"
            className={input}
            maxLength={300}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
      ) : null}
      {error ? (
        <p role="alert" className={errorBox}>
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {rejecting ? (
          <>
            <Button
              variant="danger"
              size="md"
              disabled={pending || reason.trim() === ""}
              onClick={reject}
            >
              {pending ? "Saving" : "Confirm reject"}
            </Button>
            <Button
              size="md"
              disabled={pending}
              onClick={() => {
                setRejecting(false);
                setError(null);
              }}
            >
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="primary"
              size="md"
              disabled={pending || lines.length === 0}
              onClick={approve}
            >
              {pending ? "Saving" : "Approve"}
            </Button>
            <Button
              size="md"
              disabled={pending}
              onClick={() => {
                setRejecting(true);
                setError(null);
              }}
            >
              Reject
            </Button>
          </>
        )}
      </div>

      <details
        className="text-[13px]"
        onToggle={(event) => {
          if (event.currentTarget.open) countOpened();
        }}
      >
        <summary className="cursor-pointer font-semibold text-ink">
          {quotes === 1 ? "1 quote from a call" : `${quotes} quotes from calls`}
        </summary>
        <ul className="mt-1.5 space-y-1">
          {proposal.evidence.map((item, index) => (
            <li key={`${item.callId}-${index}`}>
              <Link
                href={`/calls/${item.callId}?tab=analysis`}
                onClick={countOpened}
                className="text-ink underline decoration-line underline-offset-2 hover:decoration-ink"
              >
                {item.quote ? (
                  <>&ldquo;{item.quote}&rdquo;</>
                ) : (
                  "Quote deleted with the conversation text"
                )}
              </Link>
              {item.afterStep ? (
                <span className="ml-2 text-xs whitespace-nowrap text-ink-soft">
                  after {stepTitles[item.afterStep] ?? item.afterStep}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
        {proposal.wordingNote ? (
          <p className="mt-1.5 text-xs text-ink-soft">{proposal.wordingNote}</p>
        ) : null}
        {answerSource ? (
          <p className="mt-1 text-xs">
            <a href={answerSource} target="_blank" rel="noopener noreferrer" className={link}>
              Source of the approved answer
            </a>
          </p>
        ) : null}
      </details>
    </li>
  );
}

const whereOf = (proposal: ProposalView) =>
  proposal.action === "add_step"
    ? `New step "${proposal.step.title}"`
    : `Step "${proposal.step.title}"`;

/** The final wording of an approved suggestion, one sentence per line. */
function Wording({ lines }: { lines: string[] }) {
  return (
    <div className="mt-1 space-y-1">
      {lines.map((line, index) => (
        <p
          key={index}
          className="border-l-[3px] border-amber-400 px-3 py-0.5 text-[13px] leading-snug text-ink"
        >
          <Filled text={line} fill={NO_FILL} />
        </p>
      ))}
    </div>
  );
}

/** One approved suggestion that is not in the script yet. It can be taken back until it is promoted. */
function Waiting({
  proposal,
  onWithdrawn,
}: {
  proposal: ProposalView;
  onWithdrawn: (message: string, failed: boolean) => void;
}) {
  const [pending, start] = useTransition();

  function withdraw() {
    start(async () => {
      const result = await withdrawApprovalAction(proposal.id);
      onWithdrawn(result.ok ? withdrawnMessage(proposal.doubt) : result.message, !result.ok);
    });
  }

  return (
    <li className={`${card} space-y-2`}>
      <h3 className="text-[15px] leading-snug font-semibold text-ink">
        &ldquo;{proposal.doubt}&rdquo;
      </h3>
      <div>
        <p className="text-xs font-semibold text-ink-soft">{whereOf(proposal)}</p>
        <Wording lines={proposal.addedLines} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-ink-soft first-letter:uppercase">{decidedLine(proposal)}</p>
        <Button
          disabled={pending}
          aria-label={`Withdraw the approval of "${proposal.doubt}"`}
          onClick={withdraw}
        >
          {pending ? "Saving" : "Withdraw"}
        </Button>
      </div>
    </li>
  );
}

/**
 * The one button that changes the script: it puts every approved suggestion into one new version. The dialog
 * shows first what is added and where. What is sent is what is shown, and the database compares it with what waits.
 * While a suggestion is undecided the button is off and the line beside it says how many are left; the database
 * refuses too.
 */
function Promote({
  version,
  waiting,
  openCount,
  onDone,
}: {
  /** The version in use, which the new one is built on. */
  version: number;
  waiting: ProposalView[];
  openCount: number;
  onDone: (message: string, failed: boolean) => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const next = version + 1;
  const blocked = openCount > 0 || waiting.length === 0;

  // Script order already; suggestions for one step stand under one heading.
  const steps: { id: string; where: string; lines: string[] }[] = [];
  for (const proposal of waiting) {
    const last = steps.at(-1);
    if (last && proposal.action === "add_line" && last.id === proposal.step.id)
      last.lines.push(...proposal.addedLines);
    else
      steps.push({
        id: proposal.step.id,
        where: whereOf(proposal),
        lines: [...proposal.addedLines],
      });
  }

  function promote() {
    setError(null);
    start(async () => {
      try {
        const result = await promoteApprovedAction({
          baseVersion: version,
          suggestions: waiting.map((proposal) => ({ id: proposal.id, lines: proposal.addedLines })),
        });
        // Nothing the lead can do in the dialog helps when the list or the script is a different one now.
        const outdated =
          !result.ok &&
          ["approvals_changed", "script_changed", "suggestions_undecided"].includes(result.error);
        if (!result.ok && !outdated) return setError(result.message);
        dialog.current?.close();
        onDone(result.ok ? promotedMessage(result) : result.message, !result.ok);
      } catch {
        dialog.current?.close();
        onDone(
          "No answer came back, so it is not known whether the version was made. Look at the version in use before you promote again.",
          true,
        );
      }
    });
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          variant="primary"
          size="md"
          disabled={blocked}
          aria-haspopup="dialog"
          aria-describedby={openCount > 0 ? `${id}-undecided` : undefined}
          onClick={() => {
            setError(null);
            dialog.current?.showModal();
          }}
        >
          Promote to version {next}
        </Button>
        {openCount > 0 ? (
          <p id={`${id}-undecided`} className="text-sm text-ink-soft">
            {undecidedText(openCount)}
          </p>
        ) : null}
      </div>
      <dialog
        ref={dialog}
        aria-labelledby={`${id}-title`}
        className="m-auto w-[min(92vw,34rem)] rounded-card border border-line bg-surface p-5 text-sm text-ink shadow-card backdrop:bg-black/40"
      >
        <h2
          id={`${id}-title`}
          className="font-display text-[17px] font-extrabold tracking-[-0.02em]"
        >
          Promote to version {next}?
        </h2>
        <p className="mt-2 font-semibold">This adds:</p>
        <ol className="mt-1 space-y-2">
          {steps.map((step, index) => (
            <li key={`${step.id}-${index}`}>
              <p className="text-xs font-semibold text-ink-soft">{step.where}</p>
              <Wording lines={step.lines} />
            </li>
          ))}
        </ol>
        <p className="mt-3">
          Calls started after this use version {next}. Calls already started keep theirs.
        </p>
        {error ? (
          <p role="alert" className={`${errorBox} mt-3`}>
            {error}
          </p>
        ) : null}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button size="md" disabled={pending} onClick={() => dialog.current?.close()}>
            Cancel
          </Button>
          <Button variant="primary" size="md" disabled={pending || blocked} onClick={promote}>
            {pending ? "Saving" : `Promote to version ${next}`}
          </Button>
        </div>
      </dialog>
    </>
  );
}

/** The card that was pressed is gone after an action, so the focus goes to what happened. Runs once per message. */
const focusOnMount = (element: HTMLElement | null) => element?.focus();

/**
 * The Script page of a sales lead, in the order the work goes: what there is to decide, each suggestion a card that
 * needs nothing else to be understood; what is approved and waits; the one button that promotes all of it to a new
 * version; what was decided before. Beside it, the script in use as reference: a number marks where each open
 * suggestion would go. Nothing on the page moves by itself.
 */
export function ScriptReview({
  steps,
  doubts,
  version,
  open,
  waiting,
  decided,
  minCalls,
}: {
  steps: Step[];
  doubts: Doubt[];
  version: number;
  /** Open suggestions, most raised first. */
  open: ProposalView[];
  /** Approved suggestions that are not in a version yet, in script order. */
  waiting: ProposalView[];
  /** Rejected, promoted and closed suggestions, newest first, each with its line already worded. */
  decided: { id: string; doubt: string; line: string }[];
  /** How many calls must raise a doubt before a suggestion is made. */
  minCalls: number;
}) {
  const router = useRouter();
  const [message, setMessage] = useState<{ id: number; text: string; failed: boolean } | null>(
    null,
  );
  function report(text: string, failed = false) {
    setMessage((last) => ({ id: (last?.id ?? 0) + 1, text, failed }));
    router.refresh();
  }

  const stepTitles: Record<string, string> = { find_out: "Find out" };
  for (const step of steps) stepTitles[step.id] = step.title;

  // The same number on the card and at its place in the script. A step can have more than one.
  const known = new Set(steps.map((step) => step.id));
  const mark: Record<string, ReactNode[]> = {};
  const newSteps: { number: number; proposal: ProposalView }[] = [];
  open.forEach((proposal, index) => {
    if (proposal.action === "add_step" || !known.has(proposal.step.id))
      newSteps.push({ number: index + 1, proposal });
    else (mark[proposal.step.id] ??= []).push(<Marker key={proposal.id} value={index + 1} place />);
  });

  return (
    <div className="grid items-start gap-6 min-[1100px]:grid-cols-[minmax(0,1fr)_minmax(0,25rem)]">
      <div className="space-y-6">
        {message ? (
          <p
            key={message.id}
            ref={focusOnMount}
            tabIndex={-1}
            role={message.failed ? "alert" : "status"}
            className={`${message.failed ? errorBox : okBox} whitespace-pre-line`}
          >
            {message.text}
          </p>
        ) : null}
        <section aria-labelledby="to-decide" className="space-y-3">
          <h2 id="to-decide" className={h2}>
            To decide ({open.length})
          </h2>
          {open.length === 0 ? (
            <p className="text-sm text-ink-soft">
              Nothing to decide. Suggestions appear here when the same doubt comes up in {minCalls}{" "}
              calls.
            </p>
          ) : (
            <ol className="space-y-3">
              {open.map((proposal, index) => (
                <Decision
                  key={proposal.id}
                  number={index + 1}
                  proposal={proposal}
                  stepTitles={stepTitles}
                  onDecided={report}
                />
              ))}
            </ol>
          )}
        </section>

        <section aria-labelledby="waiting" className="space-y-3">
          <h2 id="waiting" className={h2}>
            Approved, waiting to be promoted ({waiting.length})
          </h2>
          {waiting.length === 0 ? (
            <p className="text-sm text-ink-soft">
              Nothing is waiting.{open.length > 0 ? " Approve a suggestion first." : null}
            </p>
          ) : (
            <ul className="space-y-3">
              {waiting.map((proposal) => (
                <Waiting key={proposal.id} proposal={proposal} onWithdrawn={report} />
              ))}
            </ul>
          )}
          {open.length > 0 || waiting.length > 0 ? (
            <Promote version={version} waiting={waiting} openCount={open.length} onDone={report} />
          ) : null}
        </section>

        {decided.length > 0 ? (
          <details className="rounded-card border border-line-soft bg-surface px-5 py-3 text-sm">
            <summary className="cursor-pointer font-semibold text-ink">
              Decided ({decided.length})
            </summary>
            <ul className="mt-2 divide-y divide-stone-100">
              {decided.map((item) => (
                <li key={item.id} className="py-1.5">
                  <span className="font-semibold">{item.doubt}</span>
                  <span className="text-ink-soft">: {item.line}</span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>

      {/* The reference copy stays in place while the cards scroll. It scrolls inside itself only in a window too short for it. */}
      <section
        aria-labelledby="in-use"
        className="space-y-3 min-[1100px]:sticky min-[1100px]:top-4 min-[1100px]:flex min-[1100px]:max-h-[calc(100vh-2rem)] min-[1100px]:flex-col"
      >
        <h2 id="in-use" className={`${h2} flex-none`}>
          Script in use: version {version}
        </h2>
        <div className="rounded-card border border-line-soft bg-surface p-4 min-[1100px]:min-h-0 min-[1100px]:overflow-y-auto">
          <ScriptPanel
            steps={steps}
            doubts={doubts}
            version={version}
            heading={false}
            numbered={false}
            compact
            mark={mark}
            extra={newSteps.map(({ number, proposal }) => (
              <li key={proposal.id} className="text-xs font-semibold text-ink-soft">
                New step: {proposal.step.title}
                <Marker value={number} place />
              </li>
            ))}
          />
        </div>
      </section>
    </div>
  );
}
