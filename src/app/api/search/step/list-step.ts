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
