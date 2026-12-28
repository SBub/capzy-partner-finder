/** The pure rules of the Tabs component: which tab the address asks for, and where a key moves to. */

/** The id of the tab to show: the one named in the address (by its id or an older name), else the first. */
export function activeTabId(
  tabs: { id: string; aliases?: string[] }[],
  asked: string | null,
): string {
  return (
    (asked ? tabs.find((tab) => tab.id === asked || tab.aliases?.includes(asked)) : undefined)
      ?.id ?? tabs[0].id
  );
}

/** The index a key moves to from tab `index` of `count`: Left and Right go round, Home and End jump. -1: not a tab key. */
export function tabKeyTarget(key: string, index: number, count: number): number {
  if (key === "ArrowRight") return (index + 1) % count;
  if (key === "ArrowLeft") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return -1;
}

/** The query string that opens tab `id`. The first tab needs no "tab": it is what a plain address shows. */
export function tabQuery(current: string, id: string, firstId: string): string {
  const next = new URLSearchParams(current);
  if (id === firstId) next.delete("tab");
  else next.set("tab", id);
  return next.toString();
}
