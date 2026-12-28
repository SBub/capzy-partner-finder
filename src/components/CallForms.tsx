"use client";
import { AppLink as Link } from "@/components/AppLink";
import { startTransition, useActionState, useId, useState } from "react";
import { recordResultAction, reportWrongAction, startCallAction } from "@/lib/actions/calls";
import { WRONG_OPTIONS, type CallResult, type FormState } from "@/lib/actions/options";
import { Button } from "./Button";
import { InfoTip } from "./InfoTip";
import { RESULT_OPTIONS, resultFields } from "./result-form";
import { Select } from "./Select";
import { btn, btnPrimary, checkRow, errorBox, input, label, okBox, textarea } from "./ui";

const empty: FormState = {};

/** Before a call: the do-not-call register tick, and the Call button. Recording is asked on the call itself. */
export function CallForm({ firmId }: { firmId: string }) {
  const [state, action, pending] = useActionState(startCallAction, empty);
  const [checked, setChecked] = useState(false);
  return (
    <form action={action} className="space-y-3 text-sm">
      <input type="hidden" name="firmId" value={firmId} />
      <div className="flex items-start gap-1">
        <label className={checkRow}>
          <input
            type="checkbox"
            name="numberChecked"
            checked={checked}
            onChange={(event) => setChecked(event.target.checked)}
          />
          <span>I checked this number is not on the do-not-call register (TPS / CTPS)</span>
        </label>
        <InfoTip
          about="the do-not-call register"
          above
          text="UK law: sales calls must not be made to numbers registered with the Telephone Preference Service or its corporate list. Check the number at tpsonline.org.uk before calling. This tool cannot check it for you."
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <button
          type="submit"
          disabled={!checked || pending}
          aria-describedby="call-help"
          className={btnPrimary}
        >
          {pending ? "Starting" : "Call"}
        </button>
        <p id="call-help" className="text-xs text-ink-soft">
          {checked ? "" : "Tick the box first"}
        </p>
      </div>
      {state.error ? (
        <p role="alert" className={errorBox}>
          {state.error}
          {state.link ? (
            <>
              {" "}
              <Link href={state.link.href} className="font-semibold underline underline-offset-2">
                {state.link.label}
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
    </form>
  );
}

export function ReportWrong({ firmId, isDemo }: { firmId: string; isDemo: boolean }) {
  const [state, action, pending] = useActionState(reportWrongAction, empty);
  return (
    <details className="relative text-xs">
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden font-semibold text-ink-soft underline underline-offset-2 hover:text-ink">
        Something is wrong
      </summary>
      <form
        action={action}
        className="absolute right-0 z-30 mt-1 w-80 space-y-2 rounded-card border border-line bg-surface p-3 text-sm shadow-card"
      >
        <input type="hidden" name="firmId" value={firmId} />
        <input type="hidden" name="isDemo" value={String(isDemo)} />
        <p className="text-stone-600">
          Sends a note to the people who improve the tool. The record does not change.
        </p>
        <div className="flex flex-wrap gap-2">
          {WRONG_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="submit"
              name="label"
              value={option.id}
              disabled={pending}
              className={btn}
            >
              {option.label}
            </button>
          ))}
        </div>
        {state.ok ? (
          <p role="status" className={okBox}>
            {state.ok}
          </p>
        ) : null}
        {state.error ? (
          <p role="alert" className={errorBox}>
            {state.error}
          </p>
        ) : null}
      </form>
    </details>
  );
}

/**
 * After the call: the result as five large choices, one optional note, Save. A few seconds.
 * With a recording, the doubts and the reasons are read from the transcript later, so nobody types them.
 * Without a recording the person is the only source, so the main doubt and their words are asked for too.
 * Saving never waits for the conversation or its analysis.
 */
export function ResultForm({
  callId,
  recordingRefused,
  doubts,
  today,
  impliedResult = null,
  callbackDefault,
}: {
  callId: string;
  recordingRefused: boolean;
  doubts: string[];
  today: string;
  /** Simulated call: the result the conversation ended with. It is pre-selected; the person still presses Save. */
  impliedResult?: CallResult | null;
  /** Simulated call: the date offered for a call back. */
  callbackDefault?: string;
}) {
  const [state, action, pending] = useActionState(recordResultAction, empty);
  const [chosen, setChosen] = useState<CallResult | "">("");
  const { result, suggested, callbackDate, permanentWarning, mainDoubt } = resultFields({
    chosen,
    impliedResult,
    recordingRefused,
    doubts,
  });
  // A call screen left by Back stays in the document, hidden, so fixed field ids could appear twice.
  const id = useId();
  return (
    <form
      className="space-y-4 text-sm"
      onSubmit={(event) => {
        // Sent by hand so that what was typed stays in the form when saving fails.
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        if (button?.name) formData.set(button.name, button.value);
        startTransition(() => action(formData));
      }}
    >
      <input type="hidden" name="callId" value={callId} />
      <fieldset>
        <legend className="sr-only">Result of the call</legend>
        <div className="grid grid-cols-2 gap-2">
          {RESULT_OPTIONS.map((option) => (
            <label
              key={option.id}
              className="flex min-h-12 cursor-pointer items-center justify-center rounded-field border border-line-strong bg-surface px-3 text-center text-[15px] font-semibold text-ink last:col-span-2 hover:border-ink hover:bg-mint has-checked:border-leaf has-checked:bg-mint has-checked:ring-2 has-checked:ring-leaf has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink"
            >
              <input
                type="radio"
                name="result"
                value={option.id}
                required
                className="sr-only"
                checked={result === option.id}
                onChange={() => setChosen(option.id)}
              />
              {option.label}
            </label>
          ))}
        </div>
        {suggested ? (
          <p className="mt-1.5 text-xs text-ink-soft">
            Pre-selected from the conversation. Change it if it is wrong.
          </p>
        ) : null}
      </fieldset>

      {callbackDate ? (
        <div>
          <label htmlFor={`${id}-callbackDate`} className={label}>
            Call back on
          </label>
          <input
            id={`${id}-callbackDate`}
            name="callbackDate"
            type="date"
            required
            min={today}
            defaultValue={callbackDefault}
            className={`${input} max-w-52`}
          />
        </div>
      ) : null}

      {permanentWarning ? (
        <p className={errorBox}>
          Do not contact is permanent. This firm will be blocked for everyone, in every city, and it
          can never be undone.
        </p>
      ) : null}

      {mainDoubt ? (
        <>
          <p className="text-[13px] text-ink-soft">No recording, so please note the main doubt.</p>
          <Select
            label={mainDoubt.label}
            name="mainDoubt"
            required={mainDoubt.required}
            placeholder={mainDoubt.placeholder}
            options={mainDoubt.options}
          />
          <div>
            <label htmlFor={`${id}-theirQuestions`} className={label}>
              In their words (optional)
            </label>
            <input
              id={`${id}-theirQuestions`}
              name="theirQuestions"
              type="text"
              maxLength={500}
              className={input}
            />
          </div>
        </>
      ) : null}

      <div>
        <label htmlFor={`${id}-notes`} className={label}>
          Notes (optional)
        </label>
        <textarea
          id={`${id}-notes`}
          name="notes"
          maxLength={2000}
          className={`${textarea} min-h-16`}
        />
      </div>

      {state.error ? (
        <p role="alert" className={errorBox}>
          {state.error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          name="then"
          value="next"
          disabled={pending}
          variant="primary"
          size="md"
        >
          {pending ? "Saving" : "Save and open next firm"}
        </Button>
        <Button type="submit" name="then" value="list" disabled={pending} size="md">
          Save
        </Button>
      </div>
    </form>
  );
}
