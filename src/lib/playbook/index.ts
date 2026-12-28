import type { CurrentScript, EnsureSeed, GetCallSheet, ScriptContent } from "../contracts";
import { db, must } from "../db";
import type { FactRow } from "../facts";
import { allRows, loadCurrentFacts } from "../pick/data";
import { groupPractices, peopleKeys } from "../pick/practice";
import {
  FINANCE_RULE_TEXT,
  LIST_RULES_V1,
  LIST_RULES_V2,
  LIST_RULES_V3,
  LIST_RULES_V4,
  LARGER_FIRM_RULE_TEXT,
  PHONE_RULE_TEXT,
  SCRIPT_V1,
} from "./script-v1";
import { buildCallSheet, type CallSheetWithScript, type SheetFirm } from "./sheet";

export { SCRIPT_V1 } from "./script-v1";
export { FINANCE_TAG, helpsRaiseFinance, assembleScript, type CallSheetWithScript } from "./sheet";

const STARTING_VERSION_BY = "starting version";
/** A later version that came with a change of the script text in the code, not from an approval on a screen. */
const CODE_CHANGE_BY = "code change";

let seeded = false;

/** Inserts script version 1 and list rules versions 1 to 4 if they are missing. An existing version is never touched. */
export const ensureSeed: EnsureSeed = async () => {
  if (seeded) return;
  must(
    await db().from("list_rules_version").upsert(
      {
        version: 1,
        settings: LIST_RULES_V1,
        change_summary:
          "Starting rules: 10 solo and 10 small teams, all sectors equal, no minimum.",
        approved_by: STARTING_VERSION_BY,
      },
      { onConflict: "version", ignoreDuplicates: true },
    ),
  );
  // A rule change is a new row. Earlier versions are never rewritten.
  must(
    await db().from("list_rules_version").upsert(
      {
        version: 2,
        settings: LIST_RULES_V2,
        change_summary: PHONE_RULE_TEXT,
        approved_by: STARTING_VERSION_BY,
      },
      { onConflict: "version", ignoreDuplicates: true },
    ),
  );
  must(
    await db().from("list_rules_version").upsert(
      {
        version: 3,
        settings: LIST_RULES_V3,
        change_summary: FINANCE_RULE_TEXT,
        approved_by: STARTING_VERSION_BY,
      },
      { onConflict: "version", ignoreDuplicates: true },
    ),
  );
  must(
    await db().from("list_rules_version").upsert(
      {
        version: 4,
        settings: LIST_RULES_V4,
        change_summary: LARGER_FIRM_RULE_TEXT,
        approved_by: STARTING_VERSION_BY,
      },
      { onConflict: "version", ignoreDuplicates: true },
    ),
  );
  // Script versions are records: the app's role cannot write the table. The starting version is
  // put there by a database function that only ever adds version 1, and only when it is missing.
  must(
    await db().rpc("seed_starting_script", {
      p_content: SCRIPT_V1,
      p_summary: "Starting script, before any call.",
    }),
  );
  await correctStartingScript();
  seeded = true;
};

/**
 * Brings the stored starting script in line with SCRIPT_V1 when its wording was corrected before any use.
 * While no call refers to version 1 and no later version exists, the row is corrected in place.
 * Once a call was made with it, the row is history: the corrected text is saved as a new version instead,
 * marked "code change", and the open suggestions of the older version are closed in the same step.
 * A version approved by a person is never touched.
 */
async function correctStartingScript(): Promise<void> {
  const rows = must(
    await db()
      .from("script_version")
      .select("version, content, approved_by")
      .order("version", { ascending: false })
      .limit(1),
  ) as { version: number; content: unknown; approved_by: string }[];
  const latest = rows[0];
  // Only a version that came from the code follows the code. A version approved by a person is never touched.
  if (
    !latest ||
    (latest.approved_by !== STARTING_VERSION_BY && latest.approved_by !== CODE_CHANGE_BY)
  )
    return;
  if (JSON.stringify(latest.content) === JSON.stringify(SCRIPT_V1)) return;
  const stored = latest.content as {
    steps?: { id?: string; text?: string }[];
    gatekeeper?: unknown;
  } | null;
  // Same wording, saved with the keys in another order: nothing to correct.
  if (
    stored?.gatekeeper &&
    JSON.stringify(stored.steps?.map((s) => [s.id, s.text])) ===
      JSON.stringify(SCRIPT_V1.steps.map((s) => [s.id, s.text]))
  )
    return;

  // The check ("nobody used it yet") and the correction are one step in the database, so a call that
  // starts at the same moment either sees the corrected text or stops the correction. The table
  // itself refuses any other change to a script version.
  const corrected = must(
    await db().rpc("correct_starting_script", {
      p_version: latest.version,
      p_content: SCRIPT_V1,
      p_summary: "Starting script, before any call. Wording corrected before first use.",
    }),
  ) as boolean;
  if (corrected) return;
  // The stored version is history. The new text becomes a new version, recorded as what it is: a
  // change that came with the code, approved by nobody on a screen. The database closes the open
  // suggestions of the older version in the same step.
  must(
    await db().rpc("start_script_version_from_code", {
      p_base: latest.version,
      p_content: SCRIPT_V1,
      p_summary:
        "Clearer wording: who to ask for comes first, questions about the firm are a step, the next step is a short meeting.",
    }),
  );
}

/** The script in use: the highest approved version. */
export const currentScript: CurrentScript = async () => {
  await ensureSeed();
  const row = must(
    await db()
      .from("script_version")
      .select("version, content, change_summary, approved_by, approved_at")
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ) as {
    version: number;
    content: ScriptContent;
    change_summary: string | null;
    approved_by: string;
    approved_at: string;
  } | null;
  if (!row) throw new Error("no script version is saved");
  return {
    version: row.version,
    content: row.content,
    changeSummary: row.change_summary,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
  };
};

/** The call sheet of one firm, built from saved facts and the current script. */
export const callSheet = (async (firmId: string): Promise<CallSheetWithScript> => {
  const firm = must(
    await db()
      .from("firm")
      .select("id, name, company_number, legal_form, size_label")
      .eq("id", firmId)
      .maybeSingle(),
  ) as SheetFirm | null;
  if (!firm) throw new Error("firm not found");
  const facts = (await loadCurrentFacts([firmId])).get(firmId) ?? new Map();
  const script = await currentScript();
  return buildCallSheet(
    { ...firm, siblings: await countSiblings(firmId, facts) },
    facts,
    script.content,
    new Date(),
    script.version,
  );
}) satisfies GetCallSheet;

/** Other saved companies at one of this firm's addresses that share a director, partner or owner with it. */
async function countSiblings(firmId: string, facts: Map<string, FactRow>): Promise<number> {
  const people = peopleKeys(facts);
  if (people.length === 0) return 0;
  const own = must(await db().from("firm_office").select("address_key").eq("firm_id", firmId)) as {
    address_key: string;
  }[];
  const keys = [...new Set(own.map((o) => o.address_key))];
  if (keys.length === 0) return 0;
  const offices = await allRows<{ id: string; firm_id: string; address_key: string }>((from, to) =>
    db()
      .from("firm_office")
      .select("id, firm_id, address_key")
      .in("address_key", keys)
      .order("id")
      .range(from, to),
  );
  const addresses = new Map<string, string[]>();
  for (const o of offices)
    addresses.set(o.firm_id, [...(addresses.get(o.firm_id) ?? []), o.address_key]);
  const others = [...addresses.keys()].filter((id) => id !== firmId);
  if (others.length === 0) return 0;
  const otherFacts = await loadCurrentFacts(others);
  const practices = groupPractices([
    { id: firmId, addressKeys: keys, people, sameAs: [] },
    ...others.map((id) => ({
      id,
      addressKeys: addresses.get(id) ?? [],
      people: peopleKeys(otherFacts.get(id) ?? new Map()),
      sameAs: [],
    })),
  ]);
  return (practices.get(firmId)?.length ?? 1) - 1;
}
