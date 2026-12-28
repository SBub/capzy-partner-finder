"use client";
import { useId, useState } from "react";
import { track } from "@/lib/analytics/client";
import { btn, label, textarea } from "./ui";

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function useCopied() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const message =
    state === "copied"
      ? "Copied"
      : state === "failed"
        ? "Could not copy. Select the text and copy it by hand."
        : "";
  return { setState, message };
}

export function CopyScriptButton({
  text,
  firmId,
  scriptVersion,
}: {
  text: string;
  firmId: string;
  scriptVersion: number;
}) {
  const { setState, message } = useCopied();
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        className={btn}
        onClick={async () => {
          const ok = await copy(text);
          setState(ok ? "copied" : "failed");
          if (ok) track("script_copied", { firm_id: firmId, script_version: scriptVersion });
        }}
      >
        Copy script
      </button>
      <span role="status" className="text-sm text-stone-700">
        {message}
      </span>
    </span>
  );
}

/** Copies a phone number so the salesperson can dial it on their own phone. The tool never dials. */
export function CopyPhoneButton({ phone, firmId }: { phone: string; firmId: string }) {
  const { setState, message } = useCopied();
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        className={`${btn} px-2.5 py-0.5 text-xs`}
        onClick={async () => {
          const ok = await copy(phone);
          setState(ok ? "copied" : "failed");
          if (ok) track("phone_copied", { firm_id: firmId }); // the number is never sent
        }}
      >
        Copy<span className="sr-only"> phone number</span>
      </button>
      <span role="status" className="text-xs text-stone-700">
        {message}
      </span>
    </span>
  );
}

/** The follow-up message: the salesperson edits it here and copies it. The tool never sends anything. */
export function FirstMessage({
  initial,
  firmId,
  gaps = [],
}: {
  initial: string;
  firmId: string;
  gaps?: string[];
}) {
  // A screen left by Back or a link stays in the document, hidden, so a fixed id could appear twice.
  const fieldId = useId();
  const [text, setText] = useState(initial);
  const { setState, message } = useCopied();
  return (
    <div>
      <label htmlFor={fieldId} className={label}>
        Edit it, then copy
      </label>
      {gaps.length > 0 ? (
        <p className="mb-2 text-xs">
          <mark className="rounded bg-amber-100 px-1 font-semibold text-amber-950">
            Fill in before you send: {gaps.join(", ")}
          </mark>
        </p>
      ) : null}
      <textarea
        id={fieldId}
        className={`${textarea} h-40`}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btn}
          onClick={async () => {
            const ok = await copy(text);
            setState(ok ? "copied" : "failed");
            if (ok) track("first_message_copied", { firm_id: firmId, edited: text !== initial });
          }}
        >
          Copy
        </button>
        <span role="status" className="text-sm text-stone-700">
          {message}
        </span>
      </div>
    </div>
  );
}
