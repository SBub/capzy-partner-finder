import { NextResponse } from "next/server";
import { ensureFirstGroup } from "@/lib/actions/first-group";
import { actorOrNull } from "@/lib/auth/server";
import { UUID } from "@/lib/queries/format";
import { writeOpeningLinesStep } from "@/lib/opening-line";
import { runSearchStep } from "@/lib/search";
import { makeListIfLead, writeOpeningLinesWhenDone } from "./list-step";

// One bounded piece of the search per request. The page calls this in a loop.
export const maxDuration = 60;

export async function POST(request: Request) {
  const actor = await actorOrNull();
  if (!actor) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });

  let runId = "";
  try {
    runId = String(((await request.json()) as { runId?: unknown }).runId ?? "");
  } catch {
    // handled below
  }
  if (!UUID.test(runId)) return NextResponse.json({ error: "Unknown search." }, { status: 400 });

  try {
    const run = await runSearchStep(runId);
    // Only a sales lead makes the list: see makeListIfLead.
    const listError = await makeListIfLead(actor, run, ensureFirstGroup);
    // The last step of the search: an opening line for each firm on the list, a few per request.
    const openingLinesLeft = await writeOpeningLinesWhenDone(run, writeOpeningLinesStep);
    return NextResponse.json({ run, listError, openingLinesLeft });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "The search step failed." },
      { status: 500 },
    );
  }
}
