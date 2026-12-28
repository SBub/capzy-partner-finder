"use server";
import { after } from "next/server";
import { trackServer } from "@/lib/analytics/server";
import { requireActor, type Actor } from "@/lib/auth/server";
import { processPending, type ProcessResult } from "@/lib/learning/analyse";
import {
  resetSimulation,
  simulateGroup,
  type ResetResult,
  type SimulateGroupResult,
} from "@/lib/learning/group";
import {
  approveProposal,
  getProposal,
  rejectProposal,
  type ApproveResult,
  type RejectResult,
} from "@/lib/learning/proposals";
import { getCallLearning, type CallLearning } from "@/lib/learning/queries";
import { simulateConversation, type SimulateCallResult } from "@/lib/learning/simulate";
import { UUID } from "@/lib/queries/format";

/**
 * What the screens call for the learning step. Every action checks who is signed in.
 * Deciding on a suggestion, simulating a list and resetting it are for a sales lead only: the functions
 * they call refuse a salesperson, and the database refuses again for approve and reject.
 */

const LEAD_ONLY = "Only a sales lead can do this. Nothing was changed.";
/** The role check of every lead-only action, made here on the server before anything else happens. */
const isSalesLead = (actor: Actor): boolean => actor.role === "sales_lead";

/**
 * Call page, simulated call with recording agreed: writes the made-up conversation and delivers it by
 * the webhook path. Takes a few seconds (one model call). The analysis starts after the answer is sent;
 * the page reads its state with callLearningAction. Safe to call twice.
 */
export async function simulateCallAction(callId: string): Promise<SimulateCallResult> {
  await requireActor();
  if (!UUID.test(callId))
    return { ok: false, reason: "call_not_found", message: "This call was not found." };
  const result = await simulateConversation(callId);
  if (result.ok)
    after(() =>
      processPending({ callId, limit: 1 }).then(
        () => undefined,
        () => undefined,
      ),
    );
  return result;
}

/**
 * Call page, polled while the analysis is not finished. Returns the conversation, the doubts and the
 * analysis state. If the analysis is still waiting, this also starts it after the answer is sent, so a
 * dropped background step never leaves a transcript waiting for ever.
 */
export async function callLearningAction(callId: string): Promise<CallLearning | null> {
  await requireActor();
  if (!UUID.test(callId)) return null;
  const learning = await getCallLearning(callId);
  if (learning?.transcript?.status === "received")
    after(() =>
      processPending({ callId, limit: 1 }).then(
        () => undefined,
        () => undefined,
      ),
    );
  return learning;
}

/** "Analyse again" on a call whose analysis failed. Waits for the result (one model call). */
export async function retryAnalysisAction(callId: string): Promise<ProcessResult | null> {
  await requireActor();
  if (!UUID.test(callId)) return null;
  return processPending({ callId, limit: 1 });
}

/** One step of "Simulate the list". The page calls it again while `done` is false. Sales lead only. */
export async function simulateGroupStepAction(groupId: string): Promise<SimulateGroupResult> {
  const actor = await requireActor();
  if (!isSalesLead(actor)) return { ok: false, error: "sales_lead_only", message: LEAD_ONLY };
  if (!UUID.test(groupId))
    return { ok: false, error: "group_not_found", message: "This list was not found." };
  const result = await simulateGroup(groupId, actor);
  if (result.ok && result.processed.length > 0)
    await trackServer("list_simulated", {
      group_id: groupId,
      firms: result.processed.length,
      is_simulated: true,
    });
  return result;
}

/** "Reset the simulation" for one list. Sales lead only. */
export async function resetSimulationAction(groupId: string): Promise<ResetResult> {
  const actor = await requireActor();
  if (!isSalesLead(actor)) return { ok: false, error: "sales_lead_only", message: LEAD_ONLY };
  if (!UUID.test(groupId))
    return { ok: false, error: "group_not_found", message: "This list was not found." };
  return resetSimulation(groupId, actor);
}

/** Approve a suggestion, with the lead's own wording if they changed it (one spoken sentence per line). Sales lead only. */
export async function approveProposalAction(
  proposalId: string,
  editedText?: string | null,
): Promise<ApproveResult> {
  const actor = await requireActor();
  if (!isSalesLead(actor)) return { ok: false, error: "sales_lead_only", message: LEAD_ONLY };
  if (!UUID.test(proposalId))
    return { ok: false, error: "proposal_not_found", message: "This suggestion was not found." };
  const result = await approveProposal(proposalId, actor, editedText);
  if (result.ok && result.created) {
    const proposal = await getProposal(proposalId);
    if (proposal) {
      await trackServer("suggestion_decided", {
        proposal_id: proposalId,
        decision: proposal.decision?.edited ? "changed" : "approved",
        doubt_id: proposal.doubtType,
        script_version: proposal.scriptVersion,
        is_simulated: proposal.simulatedOnly,
      });
    }
  }
  return result;
}

/** Reject a suggestion with a short reason. Sales lead only. */
export async function rejectProposalAction(
  proposalId: string,
  reason: string,
): Promise<RejectResult> {
  const actor = await requireActor();
  if (!isSalesLead(actor)) return { ok: false, error: "sales_lead_only", message: LEAD_ONLY };
  if (!UUID.test(proposalId))
    return { ok: false, error: "proposal_not_found", message: "This suggestion was not found." };
  if (!reason.trim())
    return { ok: false, error: "reason_required", message: "Give a short reason for rejecting." };
  const result = await rejectProposal(proposalId, actor, reason);
  if (result.ok && result.rejected) {
    const proposal = await getProposal(proposalId);
    if (proposal) {
      await trackServer("suggestion_decided", {
        proposal_id: proposalId,
        decision: "rejected",
        doubt_id: proposal.doubtType,
        script_version: proposal.scriptVersion,
        is_simulated: proposal.simulatedOnly,
      });
    }
  }
  return result;
}
