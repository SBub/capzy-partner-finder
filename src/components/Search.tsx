"use client";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import type { FormState } from "@/lib/actions/options";
import { pickFirstGroupAction, startSearchAction } from "@/lib/actions/search";
import type { SearchRunView } from "@/lib/contracts";
import { missingSourcesText } from "./screen-text";
import { btnPrimary, buttonClass, errorBox, statusLine } from "./ui";

const empty: FormState = {};

/** Starts the search for a saved city again, after it stopped. Only on a click. */
export function SearchAgainButton({ cityLabel }: { cityLabel: string }) {
  const [state, action, pending] = useActionState(startSearchAction, empty);
  return (
    <form action={action} className="inline">
      <input type="hidden" name="city" value={cityLabel} />
      <button type="submit" disabled={pending} className={`${buttonClass("secondary", "xs")} ml-1`}>
        {pending ? "Starting" : "Search again"}
      </button>
      {state.error ? (
        <span role="alert" className="ml-2">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}

/** One short sentence; the long text sits behind "Details", closed until someone asks for it. */
function ShortLine({
  short,
  tone = "",
  children,
}: {
  short: ReactNode;
  tone?: string;
  children: ReactNode;
}) {
  return (
    <details className={`${statusLine} ${tone}`}>
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        {short} <span className="ml-1 underline underline-offset-2">Details</span>
      </summary>
      <div className="mt-1 max-w-3xl space-y-1 border-l-2 border-line-soft pl-3 text-ink-soft">
        {children}
      </div>
    </details>
  );
}

/** Says that a source was left out of a search: one short line, which one behind "Details". */
export function MissingSources({ sources }: { sources: string[] }) {
  if (sources.length === 0) return null;
  return (
    <ShortLine short="This search ran without one of its sources." tone="text-warn">
      {missingSourcesText(sources).map((text) => (
        <p key={text}>{text}</p>
      ))}
    </ShortLine>
  );
}

/**
 * Drives a running search: one step per request, until it is done.
 * Progress is saved in the database after every step, so this page can be closed and opened again.
 */
export function SearchProgress({ initial }: { initial: SearchRunView }) {
  const router = useRouter();
  const [run, setRun] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** List firms still waiting for their opening line, once the search itself is done. */
  const [linesWaiting, setLinesWaiting] = useState(0);

  useEffect(() => {
    let stopped = false;
    const controller = new AbortController();
    async function loop() {
      let failures = 0;
      let linesLeft = Number.POSITIVE_INFINITY;
      while (!stopped) {
        try {
          const response = await fetch("/api/search/step", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ runId: initial.id }),
            signal: controller.signal,
          });
          const body = (await response.json()) as {
            run?: SearchRunView;
            error?: string;
            listError?: string | null;
            openingLinesLeft?: number;
          };
          if (!response.ok || !body.run) throw new Error(body.error ?? "The search step failed.");
          if (stopped) return;
          failures = 0;
          setRun(body.run);
          if (body.run.status !== "running") {
            if (body.listError)
              setError(`The search finished, but the list could not be made: ${body.listError}`);
            // The search is done; the opening lines of the list firms are written a few per request.
            // Asked again only while the number still waiting goes down, so it always ends.
            const left = body.openingLinesLeft ?? 0;
            if (body.run.status === "done" && left > 0 && left < linesLeft) {
              linesLeft = left;
              setLinesWaiting(left);
              continue;
            }
            router.refresh();
            return;
          }
        } catch (caught) {
          if (stopped) return;
          failures += 1;
          if (failures >= 3) {
            setError(
              `${caught instanceof Error ? caught.message : "The search step failed."} What was found so far is saved.`,
            );
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 2000 * failures));
        }
      }
    }
    void loop();
    return () => {
      stopped = true;
      controller.abort();
    };
  }, [initial.id, attempt, router]);

  return (
    <div className="space-y-1">
      <div role="status" aria-live="polite">
        <ShortLine
          short={
            run.status === "running"
              ? `Updating firms for ${run.cityLabel} in the background. You can keep working.`
              : run.status === "done"
                ? linesWaiting > 0
                  ? `Firms for ${run.cityLabel} are found. Writing an opening line for each firm on the list: ${linesWaiting} to go.`
                  : `Firms for ${run.cityLabel} are up to date.`
                : `The update for ${run.cityLabel} stopped.`
          }
        >
          <p>
            {run.progressText.replace(/[.\s]+$/, "")}. {run.firmsInPool} firms found so far.
          </p>
          <p>You can leave this page: the search continues when you come back.</p>
          {missingSourcesText(run.missingSources).map((text) => (
            <p key={text} className="text-warn">
              {text}
            </p>
          ))}
        </ShortLine>
      </div>
      {error ? (
        <p role="alert" className={`${statusLine} text-bad`}>
          {error}
          <button
            type="button"
            className={`${buttonClass("secondary", "xs")} ml-2`}
            onClick={() => {
              setError(null);
              setAttempt((n) => n + 1);
            }}
          >
            Continue the search
          </button>
        </p>
      ) : null}
    </div>
  );
}

export function PickFirstGroupButton({ cityKey }: { cityKey: string }) {
  const [state, action, pending] = useActionState(pickFirstGroupAction, empty);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="cityKey" value={cityKey} />
      <button type="submit" disabled={pending} className={btnPrimary}>
        {pending ? "Choosing" : "Choose the first 20"}
      </button>
      {state.error ? (
        <p role="alert" className={errorBox}>
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
