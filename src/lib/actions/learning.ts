"use server";
import { z } from "zod";
import { trackServer } from "@/lib/analytics/server";
import { requireActor, type Actor } from "@/lib/auth/server";
import { notifyDueWork } from "@/lib/background/due";
import { db, must } from "@/lib/db";
import {
  resetSimulation,
  simulateGroup,
  simulationProgress,
  type ResetResult,
  type SimulateGroupResult,
  type SimulationProgress,
} from "@/lib/learning/group";
import {
  approveProposal,
  getProposal,
  promoteApproved,
  rejectProposal,
  withdrawApproval,
  type ApproveResult,
  type PromoteResult,
  type RejectResult,
  type WithdrawResult,
} from "@/lib/learning/proposals";
import { getCallLearning, type CallLearning } from "@/lib/learning/queries";
import { simulateConversation, type SimulateCallResult } from "@/lib/learning/simulate";
import { UUID } from "@/lib/queries/format";

/**
 * What the screens call for the learning step. Every action checks who is signed in.
 * Deciding on a suggestion, simulating a list and resetting it are for a sales lead only: the functions
 * they call refuse a salesperson, and the database refuses again for approve,
 * reject, withdraw and promote.
 */

const LEAD_ONLY = "Only a sales lead can do this. Nothing was changed.";
/** The role check of every lead-only action, made here on the server before anything else happens. */
const isSalesLead = (actor: Actor): boolean => actor.role === "sales_lead";

/**
 * Call page, simulated call with recording agreed: writes the made-up conversation and delivers it by
 * the webhook path. Takes a few seconds (one model call). The analysis is background work that the
 * webhook asks for; the page reads its state with callLearningAction. Safe to call twice.
 */
export async function simulateCallAction(callId: string): Promise<SimulateCallResult> {
  await requireActor();
  if (!UUID.test(callId))
    return { ok: false, reason: "call_not_found", message: "This call was not found." };
  return simulateConversation(callId);
}

/**
 * Call page, polled while the analysis is not finished. Returns the conversation, the doubts and the
 * analysis state. It only reads: the background worker and its sweeper see to the work.
 */
export async function callLearningAction(callId: string): Promise<CallLearning | null> {
  await requireActor();
  if (!UUID.test(callId)) return null;
  return getCallLearning(callId);
}

/**
 * "Retry" on a call whose analysis failed: asks the background worker for a new round of attempts and
 * does not wait for it. asked is false when there is nothing to retry (analysed, waiting or being worked on).
 */
export async function retryAnalysisAction(callId: string): Promise<{ asked: boolean } | null> {
  await requireActor();
  if (!UUID.test(callId)) return null;
  const asked = must(await db().rpc("request_analysis", { p_call_id: callId })) as boolean;
  if (asked) await notifyDueWork(callId);
  return { asked };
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

/** Where the simulation of one list stands. Read while its last conversations are analysed. Sales lead only. */
export async function simulationProgressAction(
  groupId: string,
): Promise<SimulationProgress | null> {
  const actor = await requireActor();
  if (!isSalesLead(actor)) return null;
  if (!UUID.test(groupId)) return null;
  return simulationProgress(groupId);
}

/** "Reset the simulation" for one list. Sales lead only. */
export async function resetSimulationAction(groupId: string): Promise<ResetResult> {
  const actor = await requireActor();
  if (!isSalesLead(actor)) return { ok: false, error: "sales_lead_only", message: LEAD_ONLY };
  if (!UUID.test(groupId))
    return { ok: false, error: "group_not_found", message: "This list was not found." };
  return resetSimulation(groupId, actor);
}

/**
 * Approve a suggestion, with the lead's own wording if they changed it (one spoken sentence per line).
 * The script in use does not change until the approved suggestions are promoted. Sales lead only.
 */
export async function approveProposalAction(
  proposalId: string,
  editedText?: string | null,
): Promise<ApproveResult> {
  const actor = await requireActor();
  if (!isSalesLead(actor)) return { ok: false, error: "sales_lead_only", message: LEAD_ONLY };
  if (!UUID.test(proposalId))
    return { ok: false, error: "proposal_not_found", message: "This suggestion was not found." };
  const result = await approveProposal(proposalId, actor, editedText);
  if (result.ok && result.approved) {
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

/** Take an approval back, as long as it is not part of a script version. Sales lead only. */
export async function withdrawApprovalAction(proposalId: string): Promise<WithdrawResult> {
  const actor = await requireActor();
  if (!isSalesLead(actor)) return { ok: false, error: "sales_lead_only", message: LEAD_ONLY };
  if (!UUID.test(proposalId))
    return { ok: false, error: "proposal_not_found", message: "This suggestion was not found." };
  return withdrawApproval(proposalId, actor);
}

// The words are compared with the saved ones exactly, so they are checked here but never tidied.
const PROMOTE_INPUT = z.object({
  baseVersion: z.number().int(),
  suggestions: z
    .array(
      z.object({
        id: z.string().regex(UUID),
        lines: z.array(z.string().refine((line) => line.trim() !== "")).min(1),
      }),
    )
    .min(1)
    .max(50),
});

/**
 * Promote every approved suggestion together: one new script version, used from the next call.
 * Takes what the page showed, and changes nothing when that is no longer what waits or while a
 * suggestion is undecided. Sales lead only.
 */
export async function promoteApprovedAction(shown: {
  baseVersion: number;
  suggestions: { id: string; lines: string[] }[];
}): Promise<PromoteResult> {
  const actor = await requireActor();
  if (!isSalesLead(actor)) return { ok: false, error: "sales_lead_only", message: LEAD_ONLY };
  const input = PROMOTE_INPUT.safeParse(shown);
  if (!input.success)
    return {
      ok: false,
      error: "approvals_changed",
      message: "The list of approved suggestions could not be read. Nothing was promoted.",
    };
  return promoteApproved(actor, input.data);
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
