/**
 * Helpers for tests that run against the LOCAL database.
 * Every row they make is marked TEST (company number "TEST...", names "TEST ...").
 * The database refuses to delete calls, history, profiles and do-not-contact records, also for the
 * app's role, and a firm that was called cannot be deleted either. So the tests do not try: what
 * they can remove as the app (a firm nobody called) they remove here, and everything else is removed
 * after the run by the database owner (scripts/test-purge.sh, run by tests/setup/purge-after-run.ts).
 */
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { db, must } from "@/lib/db";
import { currentScript, ensureSeed } from "@/lib/playbook";

const envFile = path.resolve(__dirname, "../.env.development");
if (!process.env.SUPABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);

export function assertLocalDatabase(): void {
  const url = process.env.SUPABASE_URL ?? "";
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(url)) {
    throw new Error(
      "These tests write rows, so they only run against the local database (SUPABASE_URL on localhost).",
    );
  }
}

/** The script version the test calls use: the real current one, so the tests add no script rows. */
export let TEST_SCRIPT_VERSION = 1;
const firmIds: string[] = [];

export function testNumber(): string {
  return `TEST${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;
}

export async function ensureTestScript(): Promise<void> {
  await ensureSeed();
  TEST_SCRIPT_VERSION = (await currentScript()).version;
}

export async function makeFirm(
  companyNumber = testNumber(),
  name = "TEST Made-up Accountants",
): Promise<{ id: string; companyNumber: string }> {
  const row = must(
    await db()
      .from("firm")
      .insert({ name, company_number: companyNumber, legal_form: "ltd", size_label: "solo" })
      .select("id")
      .single(),
  ) as { id: string };
  firmIds.push(row.id);
  return { id: row.id, companyNumber };
}

/** Two made-up companies of one practice: both carry the same practice key, as the app saves it. */
export async function makeSisters(): Promise<[{ id: string }, { id: string }]> {
  const a = await makeFirm(undefined, "TEST Sister One Ltd");
  const b = await makeFirm(undefined, "TEST Sister Two Ltd");
  must(await db().from("firm").update({ practice_key: a.id }).in("id", [a.id, b.id]));
  return [a, b];
}

/** Removes a made-up firm if nobody called it. A called firm stays until the purge after the run. */
async function deleteFirm(firmId: string): Promise<void> {
  await db().from("firm").delete().eq("id", firmId);
}

export async function cleanUp(): Promise<void> {
  for (const id of firmIds.splice(0)) await deleteFirm(id);
}

/** `simulated: false` stands for a real call: only a real "do not contact" writes the permanent record. */
export function startCall(firmId: string, actor: string, simulated = true) {
  return db().rpc("start_call", {
    p_firm_id: firmId,
    p_actor: actor,
    p_script_version: TEST_SCRIPT_VERSION,
    p_number_checked: true,
    p_recording: "agreed",
    p_is_simulated: simulated,
  });
}

export async function firmStatus(firmId: string) {
  return must(await db().from("firm_status").select("*").eq("firm_id", firmId).single()) as {
    status: string;
    reserved_by: string | null;
    reserved_until: string | null;
    callback_at: string | null;
    callback_owner: string | null;
    notes_missing: boolean;
  };
}
