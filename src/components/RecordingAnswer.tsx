"use client";
import { createContext, useContext } from "react";
import { Button } from "./Button";
import { errorBox } from "./ui";

export type Recording = "agreed" | "refused";

/** The recording answer of the call on screen. The call screen owns it; the script step that asks shows it. */
export const RecordingContext = createContext<{
  answer: Recording | null;
  /** False once the result is saved, or for someone who did not start the call. */
  canAnswer: boolean;
  saving: boolean;
  problem: string | null;
  give: (answer: Recording) => void;
} | null>(null);

/**
 * Under the spoken line of the script step that asks about recording: the two answers, then the settled one.
 * The answer is given once and cannot be flipped. While it is missing, `data-current` marks the step as the current one.
 */
export function RecordingAnswer() {
  const recording = useContext(RecordingContext);
  if (!recording) return null;
  if (recording.answer) {
    return (
      <p className="mt-1.5 pl-3 text-[13px] font-semibold text-ink">
        {recording.answer === "agreed" ? "Recording agreed" : "Recording refused"}
      </p>
    );
  }
  if (!recording.canAnswer)
    return <p className="mt-1.5 pl-3 text-xs text-ink-soft">No recording answer was given.</p>;
  return (
    <div data-current className="mt-2 space-y-2 pl-3">
      <div role="group" aria-label="Their answer about recording" className="flex flex-wrap gap-2">
        <Button disabled={recording.saving} onClick={() => recording.give("agreed")}>
          They agreed
        </Button>
        <Button disabled={recording.saving} onClick={() => recording.give("refused")}>
          They refused
        </Button>
      </div>
      {recording.problem ? (
        <p role="alert" className={errorBox}>
          {recording.problem}
        </p>
      ) : null}
    </div>
  );
}
