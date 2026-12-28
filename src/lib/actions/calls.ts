"use server";
import { redirect } from "next/navigation";
import { trackServer } from "@/lib/analytics/server";
import { WRONG_LABELS, type WrongLabel } from "@/lib/analytics/events";
import { requireActor } from "@/lib/auth/server";
import { runChecks } from "@/lib/checks";
import type { CheckResult } from "@/lib/contracts";
import { db, must } from "@/lib/db";
import { currentScript, ensureSeed } from "@/lib/playbook";
import { sisterRefusal } from "@/components/practice";
import { UUID } from "@/lib/queries/format";
import {
  callbackMoment,
  explainRecordingRefusal,
  explainResultRefusal,
  explainStartRefusal,
  latestPlace,
  mainDoubtMissing,
  nextFreeFirm,
  resultNotes,
  type OwnStatus,
} from "./call-rules";
import { RESULTS, type CallResult, type FormState } from "./options";
import { callsAreSimulated } from "@/lib/calls/mode";

/** Turns the error names raised by the database into words for the salesperson. */
async function explainStartCall(
  error: { message: string; details?: string | null; hint?: string | null },
  firmId: string,
): Promise<FormState> {
  // One practice, one call: the refusal may be about a sister company of this firm.
  const sister = sisterRefusal(error, firmId);
  if (sister) {
    return {
      error: sister.text,
      link:
        sister.otherFirmId && UUID.test(sister.otherFirmId)
          ? { href: `/firms/${sister.otherFirmId}`, label: "Open that firm" }
          : undefined,
    };
  }
  // "Taken" can name the person or the result when the firm's status can be read; without it the general words are used.
  let status: OwnStatus | null = null;
  if (error.message.includes("firm_taken")) {
    try {
      status = must(
        await db()
          .from("firm_status")
          .select("status, reserved_by, reserved_until, callback_owner")
          .eq("firm_id", firmId)
          .maybeSingle(),
      ) as OwnStatus | null;
    } catch {
      status = null;
    }
  }
  return { error: explainStartRefusal(error.message, status, Date.now()) };
}

export async function startCallAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireActor();
  const firmId = String(formData.get("firmId") ?? "");
  const numberChecked = formData.get("numberChecked") === "on";
  // The recording question is asked during the call (a step of the script), so a call starts as "not asked".
  // The answer is saved with setRecordingAction.
  const recording = "not_asked";
  if (!UUID.test(firmId)) return { error: "This firm is no longer in the list." };
  if (!numberChecked)
    return { error: "Tick the box to say the number was checked against TPS / CTPS." };

  let callId: string;
  let scriptVersion: number;
  let isSimulated: boolean;
  try {
    // The prototype's rule: the tool contacts nobody, so every call is saved as simulated.
    isSimulated = callsAreSimulated();
    await ensureSeed();
    scriptVersion = (await currentScript()).version;
    const { data, error } = await db().rpc("start_call", {
      p_firm_id: firmId,
      p_actor: actor.name,
      p_script_version: scriptVersion,
      p_number_checked: true,
      p_recording: recording,
      p_is_simulated: isSimulated,
    });
    if (error) return explainStartCall(error, firmId);
    callId = String(data);
  } catch (error) {
    return {
      error: `The call could not be started and nothing was saved: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
  await trackServer("call_started", {
    firm_id: firmId,
    call_id: callId,
    recording,
    script_version: scriptVersion,
    is_simulated: isSimulated,
  });
  redirect(`/calls/${callId}`);
}

export type SetRecordingResult = { ok: true } | { ok: false; message: string };

/**
 * Saves the answer to "may I record this call?", given during the call. Only the person who holds the
 * call can answer, only while the call is open, and only once: the same answer again is fine, a
 * different one is refused. The database enforces all of it (set_recording) and writes the answer to
 * the history in the same step.
 */
export async function setRecordingAction(
  callId: string,
  answer: "agreed" | "refused",
): Promise<SetRecordingResult> {
  const actor = await requireActor();
  if (!UUID.test(callId)) return { ok: false, message: "This call was not found." };
  if (answer !== "agreed" && answer !== "refused")
    return { ok: false, message: "Choose whether recording was agreed or refused." };
  try {
    const { error } = await db().rpc("set_recording", {
      p_call_id: callId,
      p_actor: actor.name,
      p_answer: answer,
    });
    if (!error) return { ok: true };
    return { ok: false, message: explainRecordingRefusal(error.message) };
  } catch (error) {
    return {
      ok: false,
      message: `The recording answer was NOT saved: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
}

const text = (formData: FormData, key: string, max = 2000) =>
  String(formData.get(key) ?? "")
    .trim()
    .slice(0, max);

export async function recordResultAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireActor();
  const callId = text(formData, "callId");
  const result = text(formData, "result") as CallResult;
  if (!UUID.test(callId)) return { error: "This call was not found." };
  if (!RESULTS.includes(result)) return { error: "Choose the result of the call." };

  let call: {
    firm_id: string;
    recording: string;
    started_at: string;
    is_simulated: boolean;
  } | null;
  try {
    call = must(
      await db()
        .from("sales_call")
        .select("firm_id, recording, started_at, is_simulated")
        .eq("id", callId)
        .maybeSingle(),
    );
  } catch (error) {
    return {
      error: `The result was NOT saved: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
  if (!call) return { error: "This call was not found." };

  const mainDoubt = text(formData, "mainDoubt", 300);
  let callbackAt: string | null = null;
  if (result === "call_back") {
    const moment = callbackMoment(text(formData, "callbackDate", 10), Date.now());
    if ("error" in moment) return { error: moment.error };
    callbackAt = moment.at;
  }
  if (mainDoubtMissing(call.recording, result, mainDoubt)) {
    return { error: "No recording, so please choose the main doubt." };
  }

  try {
    const { error } = await db().rpc("record_result", {
      p_call_id: callId,
      p_actor: actor.name,
      p_result: result,
      p_callback_at: callbackAt,
      p_main_doubt: mainDoubt || null,
      // With a recording the reason is read from the transcript, so the form does not ask for it.
      p_not_interested_reason: null,
      p_notes: resultNotes({
        text: text(formData, "notes"),
        theirQuestions: text(formData, "theirQuestions"),
      }),
    });
    if (error) return { error: explainResultRefusal(error.message) };
  } catch (error) {
    return {
      error: `The result was NOT saved: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }

  const minutes = Math.max(
    0,
    Math.round((Date.now() - new Date(call.started_at).getTime()) / 60000),
  );
  await trackServer("result_saved", {
    firm_id: call.firm_id,
    call_id: callId,
    result,
    minutes_after_call: minutes,
    recording: call.recording,
    is_simulated: call.is_simulated,
  });
  redirect(await afterResult(call.firm_id, text(formData, "then", 10) === "next"));
}

/**
 * Where the person goes after saving: the next firm of the same list that nobody has touched yet,
 * or the list itself. Any problem here ends at the list: the result is already saved.
 */
async function afterResult(firmId: string, openNext: boolean): Promise<string> {
  try {
    const places = must(
      await db()
        .from("group_member")
        .select("group_id, position, firm_group!inner(city_key, is_demo, created_at)")
        .eq("firm_id", firmId)
        .limit(50),
    ) as unknown as {
      group_id: string;
      position: number;
      firm_group:
        | { city_key: string; is_demo: boolean; created_at: string }
        | { city_key: string; is_demo: boolean; created_at: string }[];
    }[];
    const place = latestPlace(places);
    if (!place) return "/";
    const list = `/?city=${encodeURIComponent(place.group.city_key)}`;
    if (!openNext) return list;
    const members = must(
      await db()
        .from("group_member")
        .select("firm_id, position")
        .eq("group_id", place.group_id)
        .order("position"),
    ) as { firm_id: string; position: number }[];
    const statuses = must(
      await db()
        .from("firm_status")
        .select("firm_id, status, reserved_until")
        .in(
          "firm_id",
          members.map((m) => m.firm_id),
        ),
    ) as { firm_id: string; status: string; reserved_until: string | null }[];
    const next = nextFreeFirm(members, statuses, { firmId, position: place.position }, Date.now());
    return next ? `/firms/${next}` : list;
  } catch {
    return "/";
  }
}

/** "Something is wrong": sends only a usage event with our firm id and a label. Nothing is changed. */
export async function reportWrongAction(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireActor();
  const firmId = text(formData, "firmId");
  const label = text(formData, "label") as WrongLabel;
  if (!UUID.test(firmId) || !WRONG_LABELS.includes(label))
    return { error: "That could not be reported." };
  await trackServer("firm_reported_wrong", {
    firm_id: firmId,
    label,
    is_demo: formData.get("isDemo") === "true",
  });
  return { ok: "Thank you, reported." };
}

export type ChecksState = { error?: string; results?: CheckResult[]; cityKey?: string };

export async function runChecksAction(
  _prev: ChecksState,
  formData: FormData,
): Promise<ChecksState> {
  await requireActor();
  const key = text(formData, "cityKey", 80);
  if (!key) return { error: "Choose a city first." };
  try {
    const results = await runChecks(key);
    await trackServer("checks_run", {
      city_key: key,
      passed: results.filter((r) => r.status === "pass").length,
      failed: results.filter((r) => r.status === "fail").length,
      not_run: results.filter((r) => r.status === "not_run").length,
    });
    return { results, cityKey: key };
  } catch (error) {
    return {
      error: `The checks could not be run: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
}
