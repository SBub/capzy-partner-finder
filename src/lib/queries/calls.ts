import { db, must } from "@/lib/db";
import type { ScriptContent } from "@/lib/contracts";

export type CallPageData = {
  id: string;
  firmId: string;
  firmName: string;
  actor: string;
  /** "agreed" or "refused" once answered on the call; anything else means not answered. */
  recording: string;
  isSimulated: boolean;
  startedAt: string;
  endedAt: string | null;
  result: string | null;
  mainDoubt: string | null;
  callbackAt: string | null;
  scriptVersion: number;
  script: ScriptContent | null;
};

export async function getCall(callId: string): Promise<CallPageData | null> {
  const call = must(
    await db()
      .from("sales_call")
      .select(
        "id, firm_id, actor, script_version, recording, is_simulated, started_at, ended_at, result, main_doubt",
      )
      .eq("id", callId)
      .maybeSingle(),
  ) as {
    id: string;
    firm_id: string;
    actor: string;
    script_version: number;
    recording: string;
    is_simulated: boolean;
    started_at: string;
    ended_at: string | null;
    result: string | null;
    main_doubt: string | null;
  } | null;
  if (!call) return null;
  const [firm, script, status] = await Promise.all([
    db().from("firm").select("name").eq("id", call.firm_id).maybeSingle(),
    db().from("script_version").select("content").eq("version", call.script_version).maybeSingle(),
    db().from("firm_status").select("callback_at").eq("firm_id", call.firm_id).maybeSingle(),
  ]);
  return {
    id: call.id,
    firmId: call.firm_id,
    firmName: (must(firm) as { name: string } | null)?.name ?? "this firm",
    actor: call.actor,
    recording: call.recording,
    isSimulated: call.is_simulated,
    startedAt: call.started_at,
    endedAt: call.ended_at,
    result: call.result,
    mainDoubt: call.main_doubt,
    callbackAt: (must(status) as { callback_at: string | null } | null)?.callback_at ?? null,
    scriptVersion: call.script_version,
    script:
      ((must(script) as { content: ScriptContent } | null)?.content as ScriptContent | undefined) ??
      null,
  };
}

export type ListRules = {
  version: number;
  settings: unknown;
  changeSummary: string | null;
  approvedBy: string;
  approvedAt: string;
};

export async function getListRules(): Promise<ListRules | null> {
  const row = must(
    await db()
      .from("list_rules_version")
      .select("version, settings, change_summary, approved_by, approved_at")
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ) as {
    version: number;
    settings: unknown;
    change_summary: string | null;
    approved_by: string;
    approved_at: string;
  } | null;
  return row
    ? {
        version: row.version,
        settings: row.settings,
        changeSummary: row.change_summary,
        approvedBy: row.approved_by,
        approvedAt: row.approved_at,
      }
    : null;
}
