"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/**
 * The menu of the header. On a wide screen it adds nothing: its children sit in the header row as they are.
 * On a small screen the children are folded behind a "Menu" button and open as a list under the header.
 * The menu closes with Escape, when a link in it is pressed, and when the screen changes.
 */
export function HeaderMenu({ children }: { children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  // While it is open the menu listens to the page. The header stays mounted from screen to screen, so a change
  // of screen is caught where it starts: a press outside the menu (a link or a row of the page) or Back/Forward.
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    }
    function onPress(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (button.current?.contains(target) || panel.current?.contains(target)) return;
      setOpen(false);
    }
    const close = () => setOpen(false);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("click", onPress, true);
    window.addEventListener("popstate", close);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("click", onPress, true);
      window.removeEventListener("popstate", close);
    };
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="-mr-2 ml-auto inline-flex size-11 items-center justify-center rounded-full text-ink hover:bg-mint md:hidden"
      >
        <span className="sr-only">Menu</span>
        <svg
          viewBox="0 0 20 20"
          width="20"
          height="20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
        >
          {open ? <path d="M5 5l10 10M15 5 5 15" /> : <path d="M3 5.5h14M3 10h14M3 14.5h14" />}
        </svg>
      </button>
      <div
        ref={panel}
        id={id}
        // A link in the menu was pressed: close, also when it leads to the screen already shown.
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("a")) setOpen(false);
        }}
        className={`${open ? "flex" : "hidden"} basis-full flex-col md:contents`}
      >
        {children}
      </div>
    </>
  );
}
