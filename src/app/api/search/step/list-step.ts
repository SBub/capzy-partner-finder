import type { Role } from "@/lib/auth/session";

/**
 * After a search has finished: makes the first list, for a sales lead only. Making a list is the sales lead's
 * step, so a salesperson's browser that happens to drive the search never creates one: the search still
 * advances and the page tells them a sales lead makes the list. Returns the error text if making the list failed.
 */
export async function makeListIfLead(
  actor: { name: string; role: Role },
  run: { status: string; cityKey: string },
  ensure: (cityKey: string, actorName: string) => Promise<unknown>,
): Promise<string | null> {
  if (run.status !== "done" || actor.role !== "sales_lead") return null;
  try {
    await ensure(run.cityKey, actor.name);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "unknown error";
  }
}

/** How long one request works on opening lines. The search step before it has its own budget; together they stay under the route's limit. */
export const OPENING_LINES_BUDGET_MS = 20_000;

/**
 * After a search has finished and the city has a list: writes the opening lines of the list firms,
 * a few per request. Returns how many firms are still waiting, so the page asks again until it is 0.
 * Whoever drives the search may run it: it writes website facts only, and only for firms already on
 * a list. A failure here never fails the search: the lines can be written later
 * (`yarn opening-lines`), and a firm without one shows the script as it is.
 */
export async function writeOpeningLinesWhenDone(
  run: { status: string; cityKey: string },
  write: (cityKey: string, budgetMs: number) => Promise<{ left: number }>,
): Promise<number> {
  if (run.status !== "done") return 0;
  try {
    return (await write(run.cityKey, OPENING_LINES_BUDGET_MS)).left;
  } catch {
    return 0;
  }
}
