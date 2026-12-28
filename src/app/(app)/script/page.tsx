import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ScriptReview } from "@/components/ScriptReview";
import { ScriptSkeleton } from "@/components/Skeleton";
import { decidedLine } from "@/components/suggestion-lines";
import { h1 } from "@/components/ui";
import { requireActor } from "@/lib/auth/server";
import { LEARNING_SETTINGS, allProposals, approvedProposals, openProposals } from "@/lib/learning";
import { assembleScript, currentScript } from "@/lib/playbook";

const DECIDED_SHOWN = 20;

export default function ScriptPage() {
  return (
    <div className="space-y-3">
      <Suspense fallback={<ScriptSkeleton />}>
        <Script />
      </Suspense>
    </div>
  );
}

async function Script() {
  const actor = await requireActor();
  // Script changes are decided by a sales lead. Everyone else reads the script on the firm and call pages.
  if (actor.role !== "sales_lead") redirect("/");
  const [script, open, waiting, all] = await Promise.all([
    currentScript(),
    openProposals(),
    approvedProposals(),
    allProposals(),
  ]);
  const decided = all
    .filter((proposal) => proposal.status !== "open" && proposal.status !== "approved")
    .slice(0, DECIDED_SHOWN);
  const steps = assembleScript(script.content, {
    askForNames: [],
    askOnCall: [],
    version: script.version,
  }).steps;

  return (
    <>
      <h1 className={h1}>Script</h1>
      <ScriptReview
        steps={steps}
        doubts={script.content.doubts}
        version={script.version}
        open={open}
        waiting={waiting}
        decided={decided.map((proposal) => ({
          id: proposal.id,
          doubt: proposal.doubt,
          line: decidedLine(proposal),
        }))}
        minCalls={LEARNING_SETTINGS.proposalMinCalls}
      />
    </>
  );
}
