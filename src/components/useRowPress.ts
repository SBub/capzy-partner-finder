"use client";
import { useRouter } from "next/navigation";
import { useTransition, type MouseEvent } from "react";
import { ROW_CONTROLS, rowPressOpens } from "./row-press";

/** The look of a row that can be pressed. The row's own background is added by the table. */
export const pressableRow = "cursor-pointer";

/**
 * Makes a whole table row open a page, for a pointer or a finger. The link in the row stays the way in for the
 * keyboard and for screen readers, so the row itself gets no role and no tab stop. With Ctrl or Cmd held the
 * page opens in a new tab, as the link would.
 */
export function useRowPress() {
  const router = useRouter();
  const [pending, start] = useTransition();

  function onRowClick(event: MouseEvent<HTMLElement>, href: string) {
    const target = event.target;
    const opens = rowPressOpens({
      onControl: target instanceof Element && target.closest(ROW_CONTROLS) !== null,
      selectedText: window.getSelection()?.toString() ?? "",
      handled: event.defaultPrevented,
      button: event.button,
    });
    if (!opens) return;
    if (event.metaKey || event.ctrlKey) window.open(href, "_blank", "noopener");
    else start(() => router.push(href));
  }

  return { pending, onRowClick };
}
