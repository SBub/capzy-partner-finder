import type { ScriptContent } from "../contracts";
import { db, must } from "../db";
import { loadCurrentFacts } from "../pick/data";
import { buildCallSheet, type SheetFirm } from "../playbook/sheet";
import { buildBeats, buildConversation } from "./conversation";
import { answeredByScript } from "./doubts";
import {
  modelFor,
  parseSimulateReply,
  simulateUserMessage,
  SIMULATE_SYSTEM,
  type LearningDeps,
} from "./llm";
import { planFor, type Outcome, type PersonaPlan } from "./personas";
import { SIMULATOR_SOURCE } from "./settings";
import { handleTranscriptWebhook, signWebhook, type TranscriptWebhookBody } from "./webhook";

/**
 * THE SIMULATED CONVERSATION.
 *
 * What is real: the firm, the values of its call sheet, the script lines (word for word), the webhook
 * path the transcript travels, the analysis that follows.
 * What is made up: the other speaker. One of five fixed personas (personas.ts), chosen by a fixed hash
 * of the firm and the script version; the model only puts the persona's fixed intentions into natural
 * words, and never sees the firm.
 *
 * The simulation proves the pipeline, not the insight.
 */

type CallRow = {
  id: string;
  firm_id: string;
  actor: string;
  script_version: number;
  recording: string;
  is_simulated: boolean;
  started_at: string;
  ended_at: string | null;
  result: string | null;
};

export type SimulateCallResult =
  | {
      ok: true;
      /** "stored": written and delivered now. "existing": this call already had its transcript; nothing was done. */
      transcript: "stored" | "existing";
      persona: { id: string; label: string };
      /** The result this made-up accountant's answers imply. The salesperson still saves the result. */
      impliedResult: Outcome;
      /** How the accountant's lines were written. "template" when the model was not available. */
      written: "model" | "template" | "mixed";
    }
  | {
      ok: false;
      reason:
        | "call_not_found"
        | "not_simulated"
        | "recording_not_agreed"
        | "call_not_recorded"
        | "webhook_rejected"
        | "webhook_not_configured";
      message: string;
    };

const REFUSALS = {
  call_not_found: "This call was not found.",
  not_simulated: "This is not a simulated call, so no conversation is written for it.",
  recording_not_agreed:
    "Recording was not agreed for this call, so there is no transcript. Fill in the short notes instead.",
  call_not_recorded: "This call was closed without a result, so no transcript is accepted for it.",
  webhook_not_configured: "WEBHOOK_SECRET is not set, so the transcript could not be delivered.",
} as const;

async function loadCall(callId: string): Promise<CallRow | null> {
  return must(
    await db()
      .from("sales_call")
      .select(
        "id, firm_id, actor, script_version, recording, is_simulated, started_at, ended_at, result",
      )
      .eq("id", callId)
      .maybeSingle(),
  ) as CallRow | null;
}

/** The plan of the made-up accountant for a call: persona, doubts, outcome. Fixed by the call; reads only the script version. */
export async function planForCall(call: {
  firm_id: string;
  script_version: number;
}): Promise<{ plan: PersonaPlan; script: ScriptContent }> {
  const script = (
    must(
      await db()
        .from("script_version")
        .select("content")
        .eq("version", call.script_version)
        .single(),
    ) as { content: ScriptContent }
  ).content;
  return { plan: planFor(call.firm_id, call.script_version, answeredByScript(script)), script };
}

/**
 * Writes the simulated conversation of one call and delivers it through the transcript webhook.
 * Safe to call twice: the event id is fixed by the call, so a second delivery is a duplicate and does nothing.
 *
 * Delivery is an in-process call of the webhook's own function, with a real signature made with
 * WEBHOOK_SECRET. Not an HTTP request to ourselves: on a serverless host that needs the public address,
 * passes the password gate a second time, costs a second function run and can time out waiting on itself.
 * The route file is a thin wrapper around the same function, so nothing is skipped: signature check,
 * body check, storing the event once, every rejection rule.
 */
export async function simulateConversation(
  callId: string,
  deps: LearningDeps = {},
): Promise<SimulateCallResult> {
  const refuse = (reason: keyof typeof REFUSALS) => ({
    ok: false as const,
    reason,
    message: REFUSALS[reason],
  });
  const call = await loadCall(callId);
  if (!call) return refuse("call_not_found");
  if (!call.is_simulated) return refuse("not_simulated");
  if (call.recording !== "agreed") return refuse("recording_not_agreed");
  if (call.result === "not_recorded") return refuse("call_not_recorded");

  const { plan, script } = await planForCall(call);
  const persona = { id: plan.persona.id, label: plan.persona.label };
  const existing = must(
    await db().from("call_transcript").select("meta").eq("call_id", callId).maybeSingle(),
  ) as { meta: { written?: string } } | null;
  if (existing) {
    const written =
      existing.meta?.written === "model" || existing.meta?.written === "mixed"
        ? existing.meta.written
        : "template";
    return { ok: true, transcript: "existing", persona, impliedResult: plan.outcome, written };
  }
  if (!process.env.WEBHOOK_SECRET) return refuse("webhook_not_configured");

  // The firm's sheet with the script version THIS call started with, not the newest one.
  const firm = must(
    await db()
      .from("firm")
      .select("id, name, company_number, legal_form, size_label")
      .eq("id", call.firm_id)
      .maybeSingle(),
  ) as SheetFirm | null;
  if (!firm) return refuse("call_not_found");
  const facts = (await loadCurrentFacts([call.firm_id])).get(call.firm_id) ?? new Map();
  const sheet = buildCallSheet(firm, facts, script, new Date(call.started_at), call.script_version);

  const beats = buildBeats(sheet.script.steps, plan);
  // The model gets the persona's manner and the script lines with their gaps open. Nothing about the firm leaves the app here.
  let modelLines: Map<string, string> | null = null;
  const model = modelFor("simulate", deps);
  if (model) {
    try {
      const reply = await model({
        system: SIMULATE_SYSTEM,
        user: simulateUserMessage(plan.persona, beats),
      });
      if (reply.ok) modelLines = parseSimulateReply(reply.text);
    } catch {
      modelLines = null; // the fixed lines are used: the flow still works
    }
  }
  const conversation = buildConversation({
    steps: sheet.script.steps,
    beats,
    salespersonName: call.actor,
    openingReason: sheet.openingReason,
    modelLines,
  });

  const body: TranscriptWebhookBody = {
    event_id: simulatedEventId(callId),
    call_id: callId,
    occurred_at: call.started_at,
    source: SIMULATOR_SOURCE,
    transcript: conversation.lines,
    meta: {
      simulated: true,
      persona: plan.persona.id,
      written: conversation.written,
      implied_result: plan.outcome,
      outcome_improved_by_rule: plan.outcomeImprovedByRule,
    },
  };
  const delivered = await deliverSigned(body);
  if (delivered.httpStatus !== 200 || !delivered.outcome) {
    return {
      ok: false,
      reason: "webhook_rejected",
      message: `The transcript was not accepted (${delivered.body.status}).`,
    };
  }
  if (delivered.outcome.status === "rejected") {
    return {
      ok: false,
      reason: "webhook_rejected",
      message: `The transcript was not accepted (${delivered.outcome.reason}).`,
    };
  }
  return {
    ok: true,
    transcript: delivered.outcome.status === "stored" ? "stored" : "existing",
    persona,
    impliedResult: plan.outcome,
    written: conversation.written,
  };
}

export function simulatedEventId(callId: string): string {
  return `sim-${callId}`;
}

/** Signs a body with WEBHOOK_SECRET and hands it to the webhook's own function. */
export async function deliverSigned(body: TranscriptWebhookBody | Record<string, unknown>) {
  const rawBody = JSON.stringify(body);
  const { timestamp, signature } = signWebhook(rawBody, process.env.WEBHOOK_SECRET ?? "");
  return handleTranscriptWebhook({ rawBody, timestamp, signature });
}
