"use server";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { cityHash } from "@/lib/analytics/events";
import { trackServer } from "@/lib/analytics/server";
import { requireActor } from "@/lib/auth/server";
import { ensureFirstGroup } from "./first-group";
import { cityKey, getSearchRun, startSearch } from "@/lib/search";
import type { FormState } from "./options";

export async function startSearchAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireActor();
  const label = String(formData.get("city") ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (label.length < 2 || label.length > 60) return { error: "Please type the name of a UK city." };
  let key: string;
  try {
    const started = await startSearch(label, actor.name);
    key = cityKey(label);
    await trackServer("city_searched", {
      city_key: cityHash(key),
      already_running: started.alreadyRunning,
    });
  } catch (error) {
    return {
      error: `The search could not be started: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
  redirect(`/?city=${encodeURIComponent(key)}`);
}

export async function pickFirstGroupAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const actor = await requireActor();
  // Making a list is the sales lead's step. Checked here on the server, whatever the page shows.
  if (actor.role !== "sales_lead") return { error: "Only the sales lead can make the list." };
  const key = String(formData.get("cityKey") ?? "");
  try {
    const run = await getSearchRun(key);
    if (!run || run.status !== "done")
      return { error: "The search for this city has not finished yet." };
    await ensureFirstGroup(key, actor.name);
  } catch (error) {
    return {
      error: `The list could not be made: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
  refresh();
  return {};
}
