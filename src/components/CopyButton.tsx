"use client";
import { useState } from "react";
import { track } from "@/lib/analytics/client";
import { btn } from "./ui";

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
  label = "Copy script",
  small = false,
}: {
  text: string;
  firmId: string;
  scriptVersion: number;
  /** Other words on the button when it copies a part of the script, e.g. the opening line. Counted as the same event. */
  label?: string;
  small?: boolean;
}) {
  const { setState, message } = useCopied();
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        className={small ? `${btn} px-2.5 py-0.5 text-xs` : btn}
        onClick={async () => {
          const ok = await copy(text);
          setState(ok ? "copied" : "failed");
          if (ok) track("script_copied", { firm_id: firmId, script_version: scriptVersion });
        }}
      >
        {label}
      </button>
      <span role="status" className={`${small ? "text-xs" : "text-sm"} text-stone-700`}>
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
