"use client";
import { useId, useRef } from "react";
import { tipPlace } from "./popup-place";

/**
 * A small "i" button beside a heading or label. Its explanation shows on hover and on keyboard focus,
 * stays while the pointer is over it, closes with Escape, and is read out as the button's description.
 *
 * The explanation is shown in the browser's top layer and placed from the button's position on screen,
 * so a scrolling card or a fixed footer can never cut it off. It opens below the button (or above, with `above`),
 * flips to the other side when there is no room, and moves sideways to stay inside the window.
 */
export function InfoTip({
  about,
  text,
  side = "left",
  above = false,
}: {
  about: string;
  text: string;
  side?: "left" | "right";
  above?: boolean;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLSpanElement>(null);

  function hide() {
    const element = tip.current;
    if (!element) return;
    if (typeof element.hidePopover === "function") {
      if (element.matches(":popover-open")) element.hidePopover();
    } else {
      element.style.display = "none";
    }
  }

  function show() {
    const element = tip.current;
    const trigger = button.current;
    if (!element || !trigger) return;
    if (typeof element.showPopover === "function") {
      if (!element.matches(":popover-open")) element.showPopover();
    } else {
      element.style.display = "block"; // older browsers: no top layer, still placed from the button
    }
    // Measured after it is shown, placed before the browser paints.
    const { top, left } = tipPlace(
      trigger.getBoundingClientRect(),
      { width: element.offsetWidth, height: element.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      side,
      above,
    );
    element.style.top = `${top}px`;
    element.style.left = `${left}px`;
    // When anything scrolls, the button moves away from under it: close.
    window.addEventListener("scroll", hide, { capture: true, once: true });
  }

  return (
    <span className="inline-flex" onMouseEnter={show} onMouseLeave={hide}>
      <button
        ref={button}
        type="button"
        aria-label={`About ${about}`}
        aria-describedby={id}
        // For a finger the button takes presses 8px around its drawing, without moving anything.
        className="relative inline-flex size-5 items-center justify-center rounded-full text-ink-faint hover:text-ink pointer-coarse:after:absolute pointer-coarse:after:-inset-2"
        onFocus={show}
        onBlur={hide}
        onClick={show}
        onKeyDown={(event) => {
          if (event.key === "Escape") hide();
        }}
      >
        <svg
          viewBox="0 0 16 16"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6.5" />
          <path d="M8 7.4v3.8" />
          <path d="M8 4.8v.1" />
        </svg>
      </button>
      <span
        ref={tip}
        id={id}
        role="tooltip"
        popover="manual"
        className="fixed inset-auto m-0 w-60 rounded-field border-0 bg-ink px-3 py-2 text-left text-xs leading-[17px] font-normal tracking-normal whitespace-normal text-surface normal-case shadow-card"
      >
        {text}
      </span>
    </span>
  );
}
