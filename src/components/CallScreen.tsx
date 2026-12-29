"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { setRecordingAction } from "@/lib/actions/calls";
import {
  callLearningAction,
  retryAnalysisAction,
  simulateCallAction,
} from "@/lib/actions/learning";
import type { CallResult } from "@/lib/actions/options";
import type { CallLearning } from "@/lib/learning/queries";
import { ResultForm } from "./CallForms";
import { RecordingContext, type Recording } from "./RecordingAnswer";
import { Skeleton } from "./Skeleton";
import { Tabs } from "./Tabs";
import { btn, card, errorBox, h2, muted, pill, PILL_TONE } from "./ui";

type Line = NonNullable<NonNullable<CallLearning["transcript"]>["lines"]>[number];
type FormProps = { doubts: string[]; today: string; callbackDefault?: string };

const POLL_MS = 2500;

/** The words of one line, with the quoted part marked when a found doubt points at it. */
function LineText({ text, quote }: { text: string; quote: string | null }) {
  const at = quote ? text.indexOf(quote) : -1;
  if (!quote || at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded bg-amber-200 px-0.5 text-ink">{quote}</mark>
      {text.slice(at + quote.length)}
    </>
  );
}

/** Grey blocks in the shape of a conversation, while it is being written. */
function ConversationSkeleton() {
  return (
    <div role="status" aria-busy="true" className="mt-3 space-y-3">
      <p className="flex items-center gap-2 text-sm font-semibold text-ink">
        <span aria-hidden="true" className="size-2 animate-pulse rounded-full bg-leaf" />
        Conversation in progress
      </p>
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className="space-y-2">
          <Skeleton className="h-12 w-10/12" />
          <Skeleton className="ml-auto h-10 w-8/12" />
        </div>
      ))}
    </div>
  );
}

/**
 * The call screen under its heading. The "Call" tab is the salesperson's: the conversation (or the script) and
 * the result, which never waits for anything. The "Analysis" tab is background work for the sales lead: the
 * doubts found in the conversation, each with its exact quote beside the line it came from.
 * Recording is asked on the call (a step of the script), so the answer is given here, in that step. Until then
 * the conversation side waits. Agreed: the simulated conversation is asked for, once; the server writes it only
 * once however often it is asked. Refused, or never answered: no conversation, the script and the short form.
 */
export function CallScreen({
  callId,
  initial,
  recording: initialRecording,
  recordingStep,
  script,
  stepLabels,
  saved,
  form,
}: {
  callId: string;
  initial: CallLearning;
  /** The recording answer already stored for this call, if any. */
  recording: Recording | null;
  /** The number of the script step that asks about recording. */
  recordingStep: number | null;
  /** The script of this call, already rendered. */
  script: ReactNode;
  /** Step id to its label in this call's script. */
  stepLabels: Record<string, string>;
  /** Shown instead of the form: the saved result, or why this person cannot save it. */
  saved: ReactNode | null;
  form: FormProps | null;
}) {
  const [learning, setLearning] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const [arrivedNow, setArrivedNow] = useState(false);
  const [recording, setRecording] = useState(initialRecording);
  const [answering, setAnswering] = useState(false);
  const [answerProblem, setAnswerProblem] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  // Before the answer the script is what the person reads; after it, the conversation.
  const [view, setView] = useState<"conversation" | "script">(
    initialRecording ? "conversation" : "script",
  );
  const [marked, setMarked] = useState<number | null>(null);
  const [retrying, setRetrying] = useState(false);
  const asked = useRef(false);
  const analysisLines = useRef(new Map<number, HTMLElement>());

  const transcript = learning.transcript;
  const canAnswer = saved === null && form !== null;
  const waitingForAnswer = recording === null && canAnswer;
  const hasConversation =
    transcript !== null ||
    waitingForAnswer ||
    (recording === "agreed" && (learning.canSimulate || started));
  const writing =
    recording === "agreed" && (learning.canSimulate || started) && !transcript && !problem;
  const waiting = transcript?.status === "received";

  // The made-up conversation is written on the server. Asking twice is safe, but once is enough.
  function startConversation() {
    if (asked.current) return;
    asked.current = true;
    setStarted(true);
    simulateCallAction(callId)
      .then(async (result) => {
        if (!result.ok) return setProblem(result.message);
        const next = await callLearningAction(callId);
        if (next) {
          setArrivedNow(true);
          setLearning(next);
        }
      })
      .catch(() =>
        setProblem("The conversation could not be written. Reload the page to try again."),
      );
  }

  // A page opened again after "agreed", before the conversation arrived: ask for it now.
  useEffect(() => {
    if (initialRecording === "agreed" && initial.canSimulate) startConversation();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the state the page was opened in
  }, []);

  /** The answer given at the script step. It is stored first; the database keeps one answer per call. */
  async function give(answer: Recording) {
    if (answering || recording) return; // one answer, sent once
    setAnswering(true);
    setAnswerProblem(null);
    try {
      const result = await setRecordingAction(callId, answer);
      if (!result.ok) return setAnswerProblem(result.message);
      setRecording(answer);
      if (answer === "agreed") {
        setView("conversation");
        if (learning.isSimulated) startConversation();
      }
    } catch {
      setAnswerProblem("The answer could not be saved. Try again.");
    } finally {
      setAnswering(false);
    }
  }

  // While the analysis is running, ask for its state every few seconds.
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      try {
        const next = await callLearningAction(callId);
        if (!stopped && next) setLearning(next);
      } catch {
        // the next round asks again
      }
      if (!stopped) timer = setTimeout(ask, POLL_MS);
    };
    timer = setTimeout(ask, 1200);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting, callId]);

  /** Asks for a new analysis. The state read right after it is "waiting", so the effect above takes over. */
  async function retry() {
    setRetrying(true);
    try {
      await retryAnalysisAction(callId);
      const next = await callLearningAction(callId);
      if (next) setLearning(next);
    } catch {
      // the failed state stays on screen with its Retry button
    }
    setRetrying(false);
  }

  function showLine(number: number) {
    setMarked(number);
    analysisLines.current.get(number)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  const waitingText = `Waiting for the recording answer${recordingStep !== null ? ` (step ${recordingStep})` : ""}.`;
  const quoteByLine = new Map(learning.doubts.map((doubt) => [doubt.lineNumber, doubt.quote]));
  const lines = transcript?.lines ?? null;
  const note = lines?.find((line) => line.role === "note") ?? null;
  const twoColumns =
    "grid items-start gap-5 desk:h-full desk:min-h-0 desk:grid-cols-2 desk:grid-rows-[minmax(0,1fr)]";
  const column = `${card} relative desk:max-h-full desk:overflow-y-auto`;

  /** The conversation. In the Analysis tab the quoted words are marked and a chosen line is ringed. */
  function conversation(analysis: boolean) {
    return (
      <>
        {waitingForAnswer ? (
          <p role="status" className={muted}>
            {waitingText}
          </p>
        ) : null}
        {problem ? (
          <p role="alert" className={errorBox}>
            {problem}
          </p>
        ) : null}
        {writing ? <ConversationSkeleton /> : null}
        {transcript && lines ? (
          <>
            {note || transcript.notice ? (
              <p className="rounded-md border border-amber-400 bg-amber-50 px-3 py-1 text-center text-xs font-semibold text-amber-950">
                {note?.text ?? transcript.notice}
                {transcript.templateNotice ? (
                  <span className="font-normal"> {transcript.templateNotice}</span>
                ) : null}
              </p>
            ) : null}
            <ol className="mt-3 space-y-2.5">
              {lines.map((line: Line, index) => {
                if (line.role === "note") return null;
                const mine = line.role === "salesperson";
                const animate = arrivedNow && !analysis;
                return (
                  <li
                    key={line.number}
                    ref={
                      analysis
                        ? (element) => {
                            if (element) analysisLines.current.set(line.number, element);
                            else analysisLines.current.delete(line.number);
                          }
                        : undefined
                    }
                    style={
                      animate ? { animationDelay: `${Math.min(index, 30) * 140}ms` } : undefined
                    }
                    className={`${animate ? "line-arrives" : ""} ${mine ? "mr-10" : "ml-10"}`}
                  >
                    <p className="mb-0.5 text-[11px] leading-4 text-ink-soft">
                      <span className="font-bold">{line.speaker}</span>
                      {mine && line.step ? (
                        <span> · {stepLabels[line.step] ?? line.step}</span>
                      ) : null}
                    </p>
                    <p
                      className={`px-3 py-1.5 text-sm leading-snug text-ink ${
                        mine
                          ? "rounded-r-md border-l-[3px] border-lime bg-mint font-medium"
                          : "rounded-md border border-line-soft bg-page"
                      } ${analysis && marked === line.number ? "ring-2 ring-amber-500" : ""}`}
                    >
                      {analysis ? (
                        <LineText text={line.text} quote={quoteByLine.get(line.number) ?? null} />
                      ) : (
                        line.text
                      )}
                    </p>
                  </li>
                );
              })}
            </ol>
          </>
        ) : null}
        {transcript && !lines ? (
          <p className={muted}>
            The text of this conversation was deleted, as it is 90 days after every call. What was
            found in it is kept.
          </p>
        ) : null}
      </>
    );
  }

  const persona = transcript?.persona ? (
    <p className="text-xs text-ink-soft">Character: {transcript.persona.label}</p>
  ) : null;

  const toggle = (id: "conversation" | "script", text: string) => (
    <button
      type="button"
      aria-pressed={view === id}
      onClick={() => setView(id)}
      className={`rounded-full px-3 py-1 text-[13px] font-semibold pointer-coarse:px-4 pointer-coarse:py-2.5 ${view === id ? "bg-ink text-white" : "text-ink hover:bg-mint"}`}
    >
      {text}
    </button>
  );

  const resultColumn = (
    <section aria-labelledby={`result-${callId}`} tabIndex={0} className={column}>
      <h2 id={`result-${callId}`} className={h2}>
        Result
      </h2>
      <div className="mt-3 space-y-3">
        {waitingForAnswer ? (
          <p className="text-xs text-ink-soft">
            No recording answer yet. Saved like this, the call counts as not recorded.
          </p>
        ) : null}
        {saved ??
          (form ? (
            <ResultForm
              callId={callId}
              {...form}
              recordingRefused={recording !== "agreed"}
              impliedResult={(transcript?.impliedResult as CallResult | null | undefined) ?? null}
            />
          ) : null)}
      </div>
    </section>
  );

  const context = { answer: recording, canAnswer, saving: answering, problem: answerProblem, give };

  if (!hasConversation) {
    return (
      <RecordingContext value={context}>
        <div className={`${twoColumns} desk:min-h-80 desk:flex-1`}>
          <section aria-label="Script" tabIndex={0} className={column}>
            {script}
          </section>
          {resultColumn}
        </div>
      </RecordingContext>
    );
  }

  const analysed = transcript?.status === "analysed";
  const found = (
    <div className="text-sm" aria-live="polite">
      {waitingForAnswer ? (
        <p role="status" className={muted}>
          {waitingText}
        </p>
      ) : null}
      {writing || waiting ? (
        <p role="status" className={muted}>
          Analysing in the background. Nothing here is needed to save the result.
        </p>
      ) : null}
      {problem ? <p className={muted}>Nothing to analyse: there is no conversation.</p> : null}
      {transcript?.status === "failed" ? (
        <div className="space-y-2">
          <p role="alert" className={errorBox}>
            The conversation could not be analysed:{" "}
            {(transcript.statusReason ?? "unknown reason").replace(/[.\s]+$/, "")}.
          </p>
          <button type="button" className={btn} disabled={retrying} onClick={retry}>
            {retrying ? "Analysing again" : "Retry"}
          </button>
        </div>
      ) : null}
      {analysed ? (
        <>
          {learning.doubts.length === 0 ? (
            <p>No doubts found in this call.</p>
          ) : (
            <ul className="space-y-2">
              {learning.doubts.map((doubt) => (
                <li key={doubt.id} className="rounded-md border border-line-soft p-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <span className="font-semibold">{doubt.label}</span>
                    <span className={`${pill} ${PILL_TONE[doubt.answered ? "good" : "warn"]}`}>
                      {doubt.answered ? "Answered by the script" : "Not answered by the script"}
                    </span>
                  </div>
                  {doubt.quote ? (
                    <button
                      type="button"
                      title="Show this line in the conversation"
                      className="mt-1.5 block w-full rounded-r-md border-l-[3px] border-amber-400 bg-amber-50 px-2.5 py-1 text-left text-[13px] leading-snug text-ink hover:bg-amber-100"
                      onClick={() => showLine(doubt.lineNumber)}
                    >
                      &ldquo;{doubt.quote}&rdquo;
                    </button>
                  ) : (
                    <p className="mt-1.5 text-xs text-ink-soft">
                      The quote was deleted with the conversation text.
                    </p>
                  )}
                  {doubt.afterStep ? (
                    <p className="mt-1 text-xs text-ink-soft">
                      After step:{" "}
                      {stepLabels[doubt.afterStep] ?? doubt.afterStepTitle ?? doubt.afterStep}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {(transcript.doubtsRejected ?? 0) > 0 ? (
            <p className="mt-2 text-xs text-ink-soft">
              {transcript.doubtsRejected === 1
                ? "1 quote was"
                : `${transcript.doubtsRejected} quotes were`}{" "}
              dropped because {transcript.doubtsRejected === 1 ? "it was" : "they were"} not in the
              transcript.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );

  return (
    <RecordingContext value={context}>
      <Tabs
        label="Call"
        tabs={[
          {
            id: "call",
            label: "Call",
            ownScroll: true,
            content: (
              <div className={twoColumns}>
                <section
                  aria-label={view === "conversation" ? "Conversation" : "Script"}
                  tabIndex={0}
                  className={column}
                >
                  <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <div className="flex gap-1 rounded-full border border-line p-0.5">
                      {toggle("conversation", "Conversation")}
                      {toggle("script", "Script")}
                    </div>
                    {view === "conversation" ? persona : null}
                  </div>
                  {view === "conversation" ? conversation(false) : null}
                  <div className={view === "conversation" ? "hidden" : ""}>{script}</div>
                </section>
                {resultColumn}
              </div>
            ),
          },
          {
            id: "analysis",
            label: "Analysis",
            count: analysed ? learning.doubts.length : undefined,
            ownScroll: true,
            content: (
              <div className={twoColumns}>
                <section aria-labelledby={`found-${callId}`} tabIndex={0} className={column}>
                  <h2 id={`found-${callId}`} className={h2}>
                    What the AI found
                  </h2>
                  <div className="mt-2">{found}</div>
                </section>
                <section
                  aria-label="Conversation, with the quoted words marked"
                  tabIndex={0}
                  className={column}
                >
                  <div className="mb-3 flex flex-wrap items-baseline gap-x-3">
                    <h2 className={h2}>Conversation</h2>
                    {persona}
                  </div>
                  {conversation(true)}
                </section>
              </div>
            ),
          },
        ]}
      />
    </RecordingContext>
  );
}
