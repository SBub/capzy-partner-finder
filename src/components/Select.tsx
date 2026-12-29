"use client";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { listPlace, type ListPlace } from "./popup-place";
import { selectKey } from "./select-keys";
import { input, label as labelClass } from "./ui";

export type SelectOption = { value: string; label: string };

/**
 * The app's own choose-one list, used instead of the browser's: a button that opens a list of options.
 * It looks like the City box on the Firms page (same field, same panel, same option styles), with a tick on
 * the chosen option. Keyboard: Enter, Space or the arrows open it; arrows, Home and End move; a letter jumps to
 * the next option starting with it; Enter or Space chooses; Escape closes. Focus never leaves the button.
 * The list is shown in the browser's top layer, so nothing can clip it. With `name` the value is sent with a form.
 */
export function Select({
  label,
  options,
  value,
  defaultValue,
  onChange,
  name,
  required = false,
  placeholder = "Choose",
  className = "",
}: {
  label: string;
  options: SelectOption[];
  /** Given: the caller holds the value. Left out: the list holds it itself, starting from `defaultValue`. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  required?: boolean;
  /** Shown while nothing is chosen. */
  placeholder?: string;
  className?: string;
}) {
  const id = useId();
  const [own, setOwn] = useState(defaultValue ?? "");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [place, setPlace] = useState<ListPlace>({ left: 0, minWidth: 0, maxHeight: 320 });
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const current = value ?? own;
  const chosen = options.find((option) => option.value === current) ?? null;

  // The page moved under the open list: close it rather than leave it floating in the wrong place.
  function onPageMove(event: Event) {
    if (event.target instanceof Node && panel.current?.contains(event.target)) return;
    close();
  }

  function show(at: number) {
    const box = trigger.current?.getBoundingClientRect();
    if (!box || !panel.current) return;
    setPlace(listPlace(box, { width: window.innerWidth, height: window.innerHeight }));
    setActive(at);
    setOpen(true);
    if (!panel.current.matches(":popover-open")) panel.current.showPopover();
    window.addEventListener("scroll", onPageMove, true);
    window.addEventListener("resize", onPageMove);
    reveal(at);
  }

  function close() {
    setOpen(false);
    setActive(-1);
    if (panel.current?.matches(":popover-open")) panel.current.hidePopover();
    window.removeEventListener("scroll", onPageMove, true);
    window.removeEventListener("resize", onPageMove);
  }

  function reveal(index: number) {
    requestAnimationFrame(() =>
      document.getElementById(`${id}-option-${index}`)?.scrollIntoView({ block: "nearest" }),
    );
  }

  function move(index: number) {
    setActive(index);
    reveal(index);
  }

  function choose(option: SelectOption) {
    if (value === undefined) setOwn(option.value);
    if (option.value !== current) onChange?.(option.value);
    close();
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const result = selectKey(
      event.key,
      {
        labels: options.map((option) => option.label),
        open,
        active,
        chosen: options.findIndex((option) => option.value === current),
      },
      event.ctrlKey || event.metaKey || event.altKey,
    );
    if (!result) return;
    if (result.handled) event.preventDefault();
    const { action } = result;
    if (action.do === "show") show(action.at);
    else if (action.do === "move") move(action.to);
    else if (action.do === "choose") choose(options[action.index]);
    else {
      event.stopPropagation();
      close();
    }
  }

  return (
    <div className={`relative ${className}`}>
      <span id={`${id}-label`} className={labelClass} onClick={() => trigger.current?.focus()}>
        {label}
      </span>
      <button
        ref={trigger}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-labelledby={`${id}-label ${id}-value`}
        aria-activedescendant={open && active >= 0 ? `${id}-option-${active}` : undefined}
        aria-required={required || undefined}
        className={`${input} flex w-full cursor-pointer items-center justify-between gap-2 text-left`}
        onClick={() =>
          open
            ? close()
            : show(
                Math.max(
                  0,
                  options.findIndex((option) => option.value === current),
                ),
              )
        }
        onBlur={close}
        onKeyDown={onKeyDown}
      >
        <span id={`${id}-value`} className={`min-w-0 truncate ${chosen ? "" : "text-placeholder"}`}>
          {chosen ? chosen.label : placeholder}
        </span>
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
          className="flex-none text-ink-soft"
        >
          <path d="M2.5 4.5 6 8l3.5-3.5" />
        </svg>
      </button>
      {name ? (
        // Sent with the form. When a choice is required, the browser's own "fill in this field" points here.
        <input
          tabIndex={-1}
          aria-hidden="true"
          name={name}
          value={current}
          required={required}
          onChange={() => {}}
          onFocus={() => trigger.current?.focus()}
          className="pointer-events-none absolute bottom-0 left-4 h-px w-px opacity-0"
        />
      ) : null}
      <div
        ref={panel}
        popover="manual"
        className="fixed inset-auto m-0 overflow-y-auto rounded-field border border-line bg-surface p-0 py-1 text-ink shadow-card"
        style={place}
      >
        <ul id={`${id}-list`} role="listbox" aria-labelledby={`${id}-label`}>
          {options.map((option, index) => (
            <li
              key={option.value}
              id={`${id}-option-${index}`}
              role="option"
              aria-selected={option.value === current}
              className={`flex cursor-pointer items-center gap-2 py-1.5 pr-4 pl-2.5 text-[13px] pointer-coarse:py-3 pointer-coarse:text-sm ${index === active ? "bg-mint" : "hover:bg-mint"} ${option.value === current ? "font-semibold" : ""}`}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(option)}
            >
              <svg
                viewBox="0 0 12 12"
                width="12"
                height="12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className={`flex-none text-leaf ${option.value === current ? "" : "invisible"}`}
              >
                <path d="M2.5 6.5 5 9l4.5-5.5" />
              </svg>
              <span className="whitespace-nowrap">{option.label}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
