import { currentGroup, pickGroup } from "@/lib/pick";
import { ensureSeed } from "@/lib/playbook";

/** When a search is finished and no group exists yet, pick the first group. Safe to run twice. */
export async function ensureFirstGroup(cityKey: string, actorName: string): Promise<void> {
  if (await currentGroup(cityKey)) return;
  await ensureSeed();
  await pickGroup(cityKey, 1, actorName);
}
