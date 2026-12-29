"use client";
import { useSearchParams } from "next/navigation";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { activeTabId, tabKeyTarget, tabQuery } from "./tabs-keys";

export type TabItem = {
  id: string;
  label: string;
  count?: number;
  content: ReactNode;
  /** Older names of this tab that still open it from a saved link. */
  aliases?: string[];
  /** On a large screen the panel scrolls as one column, unless its content has its own scrolling columns. */
  ownScroll?: boolean;
};

/**
 * Tabs whose choice lives in the address (?tab=prep), so a link opens the right tab and Back works.
 * On a large screen the tab row stays in place and the panel below it is what scrolls.
 * All panels are on the page; the ones not chosen are hidden, so what was typed or ticked in one is kept.
 * Keys: Left and Right move between tabs, Home and End jump to the first and last.
 */
export function Tabs({ label, tabs }: { label: string; tabs: TabItem[] }) {
  const params = useSearchParams();
  const active = activeTabId(tabs, params.get("tab"));
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({});

  function choose(id: string, focus = false) {
    const query = tabQuery(params.toString(), id, tabs[0].id);
    window.history.pushState(null, "", query ? `?${query}` : window.location.pathname);
    if (focus) buttons.current[id]?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const to = tabKeyTarget(
      event.key,
      tabs.findIndex((tab) => tab.id === active),
      tabs.length,
    );
    if (to < 0) return;
    event.preventDefault();
    choose(tabs[to].id, true);
  }

  return (
    <div className="desk:flex desk:min-h-[360px] desk:flex-1 desk:flex-col">
      <div
        role="tablist"
        aria-label={label}
        className="flex flex-wrap gap-x-1 border-b border-line desk:flex-none"
      >
        {tabs.map((tab) => {
          const selected = tab.id === active;
          return (
            <button
              key={tab.id}
              ref={(element) => {
                buttons.current[tab.id] = element;
              }}
              type="button"
              role="tab"
              id={`tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              className={`-mb-px rounded-t-md border-b-2 px-3 py-2 font-display text-sm font-semibold pointer-coarse:py-3 ${selected ? "border-leaf text-ink" : "border-transparent text-ink-soft hover:text-ink"}`}
              onClick={() => choose(tab.id)}
              onKeyDown={onKeyDown}
            >
              {tab.label}
              {tab.count !== undefined ? (
                <span className="ml-1.5 rounded-full bg-mint px-1.5 py-px text-xs font-bold text-leaf tabular-nums">
                  {tab.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`panel-${tab.id}`}
          aria-labelledby={`tab-${tab.id}`}
          hidden={tab.id !== active}
          tabIndex={0}
          className={`relative pt-4 desk:min-h-0 desk:flex-1 ${tab.ownScroll ? "" : "desk:overflow-y-auto desk:pr-1 desk:pb-3"}`}
        >
          {tab.content}
        </div>
      ))}
    </div>
  );
}
