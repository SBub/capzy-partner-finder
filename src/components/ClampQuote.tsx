"use client";
import { useState } from "react";

/** The exact words a fact came from. Long ones are cut to three lines until clicked. */
export function ClampQuote({ text, about }: { text: string; about?: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 150;
  return (
    <blockquote className="mt-1 border-l-2 border-stone-300 pl-3 text-[13px] leading-[18px] text-stone-700">
      <span className="sr-only">Exact words{about ? ` for ${about}` : ""}: </span>
      {about ? (
        <span className="font-medium not-italic" aria-hidden="true">
          {about}:{" "}
        </span>
      ) : null}
      <span className={long && !open ? "line-clamp-3" : undefined}>&ldquo;{text}&rdquo;</span>
      {long ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="mt-0.5 text-xs font-semibold text-ink-soft underline underline-offset-2 hover:text-ink"
        >
          {open ? "Show less" : "Show all"}
        </button>
      ) : null}
    </blockquote>
  );
}
