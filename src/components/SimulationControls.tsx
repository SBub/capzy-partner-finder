"use client";
import { Button } from "./Button";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AppLink as Link } from "@/components/AppLink";
import {
  resetSimulationAction,
  simulateGroupStepAction,
  simulationProgressAction,
} from "@/lib/actions/learning";
import type { SimulationProgress } from "@/lib/learning/group";
import { displayName } from "./names";
import { resetSummary, stillAnalysing } from "./screen-text";
import { btn, errorBox, link, okBox } from "./ui";

const SKIP_REASON: Record<string, string> = {
  firm_taken: "reserved by someone",
  called_today: "already called today",
  do_not_contact: "do not contact",
  do_not_call: "on the do-not-call register",
  practice_already_contacted: "its practice was already contacted",
  already_called: "has a real call",
  firm_not_found: "firm not found",
};
const item =
  "block w-full px-3 py-1.5 text-left text-[13px] font-semibold text-ink hover:bg-mint disabled:text-placeholder disabled:hover:bg-transparent pointer-coarse:py-3";
const MAX_ROUNDS = 80;
const IDLE_ROUNDS = 4;
/** After the calls: how often the analysis is looked at, and for how long at most. */
const WATCH_EVERY_MS = 2500;
const WATCH_FOR_MS = 3 * 60_000;

type Note = { firmId: string; text: string };

/**
 * Sales lead only, on the right of the Firms toolbar: one "Simulation" button whose menu runs the simulated calls
 * for this list a few firms at a time, or takes them all away again. Everything is kept on the server, so leaving the page loses nothing:
 * pressing Run again carries on where it stopped.
 */
export function SimulationControls({
  groupId,
  initial,
  busyElsewhere,
  names,
}: {
  groupId: string;
  initial: SimulationProgress;
  /** Read on the server from the run's lease: another person is running the simulated calls of this list right now. */
  busyElsewhere: boolean;
  names: Record<string, string>;
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [latest, setLatest] = useState<SimulationProgress | null>(null);
  const [running, setRunning] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [finished, setFinished] = useState(false);
  const [watching, setWatching] = useState(false);
  const [skipped, setSkipped] = useState<Note[]>([]);
  const [problems, setProblems] = useState<Note[]>([]);
  const [details, setDetails] = useState(false);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const progress = latest ?? initial;

  // The table behind is read again after every step. The next step waits for it (a few seconds at most),
  // because a new request would otherwise overtake the reading and the statuses would lag behind the count.
  const afterRefresh = useRef<(() => void) | null>(null);
  useEffect(() => {
    afterRefresh.current?.();
    afterRefresh.current = null;
  }, [initial]);
  function refreshAndWait(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 5000);
      afterRefresh.current = () => {
        clearTimeout(timer);
        resolve();
      };
      router.refresh();
    });
  }
  // A run that this page does not drive: look again every few seconds, so the button comes back when it is over.
  useEffect(() => {
    if (!busyElsewhere || running) return;
    const timer = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(timer);
  }, [busyElsewhere, running, router]);
  // The calls are done and their conversations are being analysed in the background: look until that is
  // over too. Nothing depends on this page; it only waits so that it can say what was found.
  useEffect(() => {
    if (!watching) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const until = Date.now() + WATCH_FOR_MS;
    const look = async () => {
      const next = await simulationProgressAction(groupId).catch(() => null);
      if (stopped) return;
      if (next) setLatest(next);
      if ((next && !stillAnalysing(next)) || Date.now() >= until) {
        setWatching(false);
        setFinished(true);
        router.refresh();
        return;
      }
      timer = setTimeout(look, WATCH_EVERY_MS);
    };
    timer = setTimeout(look, WATCH_EVERY_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [watching, groupId, router]);
  const analysing = stillAnalysing(progress);
  const busy = running || resetting || busyElsewhere;
  const nameOf = (firmId: string) =>
    names[firmId] ? displayName(names[firmId]) : "A firm outside this list";

  async function run() {
    if (busy) return;
    setRunning(true);
    setFinished(false);
    setWatching(false);
    setError(null);
    setMessage(null);
    const seenSkipped = new Map<string, string>();
    const seenProblems = new Map<string, string>();
    let idle = 0;
    try {
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        const result = await simulateGroupStepAction(groupId);
        if (!result.ok) {
          setError(result.message);
          break;
        }
        for (const item of result.skipped)
          seenSkipped.set(item.firmId, SKIP_REASON[item.reason] ?? item.reason);
        for (const item of result.problems) seenProblems.set(item.firmId, item.message);
        setSkipped([...seenSkipped].map(([firmId, text]) => ({ firmId, text })));
        setProblems([...seenProblems].map(([firmId, text]) => ({ firmId, text })));
        setLatest(result.progress);
        // The table behind shows the new statuses as they are saved.
        await refreshAndWait();
        if (result.done) {
          if (stillAnalysing(result.progress)) setWatching(true);
          else setFinished(true);
          break;
        }
        idle = result.processed.length === 0 ? idle + 1 : 0;
        if (idle >= IDLE_ROUNDS) {
          setError(
            "The simulated calls stopped making progress. Press Run simulated calls to carry on.",
          );
          break;
        }
        if (result.processed.length === 0)
          await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    } catch {
      setError("A request failed. What was done is saved; press Run simulated calls to carry on.");
    }
    setRunning(false);
  }

  async function reset() {
    if (running || resetting || busyElsewhere) return;
    setResetting(true);
    setWatching(false);
    setError(null);
    try {
      const result = await resetSimulationAction(groupId);
      dialog.current?.close();
      if (!result.ok) {
        setError(result.message);
      } else {
        setMessage(resetSummary(result));
        setLatest(null);
        setFinished(false);
        setSkipped([]);
        setProblems([]);
        router.refresh();
      }
    } catch {
      dialog.current?.close();
      setError("The reset failed. Nothing was removed.");
    }
    setResetting(false);
  }

  const hasNotes = skipped.length > 0 || problems.length > 0;
  const started = progress.simulated > 0;

  return (
    <>
      <div
        className="relative ml-auto self-end"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setMenu(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") setMenu(false);
        }}
      >
        <div className="flex h-9 items-center justify-end gap-3 pointer-coarse:h-11">
          <p
            className="flex items-center gap-2 text-[13px] whitespace-nowrap text-ink-soft"
            role="status"
          >
            {started || busy ? (
              // On a small screen the sentence is for screen readers only: it does not fit beside the Filter
              // button. A run that is at work shows its count on the button there.
              <span className="max-lg:sr-only">
                {progress.withResult} of {progress.total} simulated calls done
                {watching && analysing ? `. ${analysing.now}` : null}
              </span>
            ) : null}
            {hasNotes ? (
              <button
                type="button"
                aria-expanded={details}
                className={link}
                onClick={() => setDetails(!details)}
              >
                Details
              </button>
            ) : null}
          </p>
          {running || busyElsewhere ? (
            // A run is at work: nothing to open. Run and Reset come back when it is over.
            <button
              type="button"
              disabled
              aria-disabled="true"
              className={`${btn} gap-2 text-ink-soft`}
            >
              <span
                aria-hidden="true"
                className="size-3 animate-spin rounded-full border-2 border-line-strong border-t-leaf motion-reduce:animate-none"
              />
              Simulating
              <span aria-hidden="true" className="tabular-nums lg:hidden">
                {progress.withResult}/{progress.total}
              </span>
            </button>
          ) : (
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menu}
              disabled={resetting}
              className={`${btn} gap-1.5`}
              onClick={() => setMenu(!menu)}
            >
              Simulation
              <svg
                viewBox="0 0 12 12"
                width="12"
                height="12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M2.5 4.5 6 8l3.5-3.5" />
              </svg>
            </button>
          )}
        </div>
        {menu && !busy ? (
          <div
            role="menu"
            aria-label="Simulation"
            className="absolute top-full right-0 z-30 mt-1 w-56 rounded-field border border-line bg-surface py-1 shadow-card"
          >
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={() => {
                setMenu(false);
                run();
              }}
            >
              {started && progress.withResult < progress.total
                ? "Continue simulated calls"
                : "Run simulated calls"}
            </button>
            {started ? (
              <button
                type="button"
                role="menuitem"
                className={item}
                onClick={() => {
                  setMenu(false);
                  dialog.current?.showModal();
                }}
              >
                Reset simulated calls
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className={`${errorBox} order-last basis-full`}>
          {error}
        </p>
      ) : null}
      {message ? (
        <p role="status" className={`${okBox} order-last basis-full`}>
          {message}
        </p>
      ) : null}
      {finished && !running ? (
        <p role="status" className={`${okBox} order-last basis-full`}>
          {analysing ? (
            analysing.later
          ) : progress.openProposals > 0 ? (
            <>
              {progress.openProposals === 1
                ? "A script improvement was found."
                : `${progress.openProposals} script improvements were found.`}{" "}
              <Link href="/script" className={link}>
                Review
              </Link>
            </>
          ) : (
            "All simulated calls for this list are done. No script improvement was found."
          )}
        </p>
      ) : null}
      {details && hasNotes ? (
        <div className="order-last basis-full rounded-field border border-line bg-surface px-3 py-2 text-[13px]">
          {skipped.length > 0 ? (
            <>
              <p className="font-semibold">Skipped, not simulated ({skipped.length})</p>
              <ul className="mt-0.5">
                {skipped.map((item) => (
                  <li key={item.firmId}>
                    {nameOf(item.firmId)}: {item.text}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {problems.length > 0 ? (
            <>
              <p className={`font-semibold text-bad ${skipped.length > 0 ? "mt-2" : ""}`}>
                Problems ({problems.length})
              </p>
              <ul className="mt-0.5">
                {problems.map((item) => (
                  <li key={item.firmId}>
                    {nameOf(item.firmId)}: {item.text}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}

      <dialog
        ref={dialog}
        aria-labelledby="reset-simulation-title"
        className="m-auto w-[min(92vw,30rem)] rounded-card border border-line bg-surface p-5 text-sm text-ink shadow-card backdrop:bg-black/40"
      >
        <h2
          id="reset-simulation-title"
          className="font-display text-[17px] font-extrabold tracking-[-0.02em]"
        >
          Reset simulated calls for this list?
        </h2>
        <p className="mt-2 font-semibold">This removes:</p>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          <li>
            {progress.simulated === 1
              ? "the 1 simulated call"
              : `the ${progress.simulated} simulated calls`}{" "}
            of this list, with their conversations, the doubts found in them and their lines in
            History
          </li>
          <li>the statuses those calls gave: each firm goes back to the status it had before</li>
          <li>
            script suggestions that rest only on these calls, and script versions made only from
            them
          </li>
        </ul>
        <p className="mt-2">
          <span className="font-semibold">Not touched:</span> real calls, the do-not-contact list,
          and a script version that other calls or suggestions still use.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button disabled={resetting} onClick={() => dialog.current?.close()}>
            Cancel
          </Button>
          <Button variant="danger" disabled={resetting} onClick={reset}>
            {resetting ? "Removing" : "Remove them"}
          </Button>
        </div>
      </dialog>
    </>
  );
}
