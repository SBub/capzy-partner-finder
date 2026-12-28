import { db, must } from "@/lib/db";
import type { PracticeState } from "@/components/practice";

type Row = {
  asked_firm_id: string;
  firm_id: string;
  status: string;
  changed_at: string | null;
  reserved_by: string | null;
  reserved_until: string | null;
  practice_size: number;
};

/** The state of the practice a firm belongs to, as the database sees it. Null when the firm has no status yet. */
export async function getPracticeState(firmId: string): Promise<PracticeState | null> {
  const rows = must(await db().rpc("practice_status", { p_firm_id: firmId })) as Row[] | null;
  const row = rows?.[0];
  if (!row) return null;
  let name: string | null = null;
  if (row.firm_id !== firmId) {
    const other = must(
      await db().from("firm").select("name").eq("id", row.firm_id).maybeSingle(),
    ) as { name: string } | null;
    name = other?.name ?? null;
  }
  return {
    firmId: row.firm_id,
    name,
    status: row.status,
    changedAt: row.changed_at,
    reservedBy: row.reserved_by,
    reservedUntil: row.reserved_until,
    size: row.practice_size,
    readAtMs: Date.now(),
  };
}
