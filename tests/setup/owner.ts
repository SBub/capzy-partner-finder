/**
 * Set-up and clean-up writes that the app's role is not allowed to make.
 *
 * The record tables (calls, history, statuses, lists, script versions, the do-not-contact list) can
 * only be written through the database functions that keep their rules: the app's role has no right
 * to insert, update or delete there. A test sometimes needs a starting point those functions do not
 * offer (a made-up script line, a demo list, a firm that already has a status). It gets it here, as
 * the DATABASE OWNER inside the local container, the same way the purge after the run works.
 * The owner is still bound by the guards (triggers): this cannot edit a permanent record either.
 *
 * Only for made-up rows. Never used by the app.
 */
import { spawnSync } from "node:child_process";

const CONTAINER = process.env.SUPABASE_DB_CONTAINER ?? "supabase_db_app";
const NAME = /^[a-z_][a-z0-9_]*$/;

function name(text: string): string {
  if (!NAME.test(text)) throw new Error(`not a plain table or column name: ${text}`);
  return text;
}

/** A JSON value as an SQL literal, safe whatever the text holds. */
function json(value: unknown): string {
  const text = JSON.stringify(value);
  let tag = "owner";
  while (text.includes(`$${tag}$`)) tag += "x";
  return `$${tag}$${text}$${tag}$::jsonb`;
}

/** Runs SQL as the database owner. Stops at the first error and throws it. Returns what was printed. */
export function ownerSql(sql: string): string {
  const res = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      CONTAINER,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-q",
      "-A",
      "-t",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    { input: sql, encoding: "utf8", timeout: 30_000 },
  );
  if (res.error || res.status !== 0) {
    throw new Error(`owner SQL failed: ${(res.stderr || res.stdout || String(res.error)).trim()}`);
  }
  return res.stdout ?? "";
}

/** Inserts rows (objects with column names) and returns them as saved. */
export function ownerInsert<T = Record<string, unknown>>(
  table: string,
  rows: Record<string, unknown> | Record<string, unknown>[],
): T[] {
  const list = Array.isArray(rows) ? rows : [rows];
  if (list.length === 0) return [];
  const t = name(table);
  const columns = [...new Set(list.flatMap((row) => Object.keys(row)))].map(name).join(", ");
  const out = ownerSql(
    `insert into public.${t} (${columns}) select ${columns} from jsonb_populate_recordset(null::public.${t}, ${json(list)}) returning to_jsonb(${t}.*);`,
  );
  return out
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => JSON.parse(line) as T);
}

function condition(where: Record<string, string | number | (string | number)[]>): string {
  const parts = Object.entries(where).map(
    ([column, value]) =>
      `${name(column)}::text in (select jsonb_array_elements_text(${json((Array.isArray(value) ? value : [value]).map(String))}))`,
  );
  if (parts.length === 0) throw new Error("a condition is required");
  return parts.join(" and ");
}

/** Sets columns on the rows that match (column = value, or column in values). */
export function ownerUpdate(
  table: string,
  set: Record<string, unknown>,
  where: Record<string, string | number | (string | number)[]>,
): void {
  const t = name(table);
  const columns = Object.keys(set).map(name).join(", ");
  ownerSql(
    `update public.${t} set (${columns}) = (select ${columns} from jsonb_populate_record(null::public.${t}, ${json(set)})) where ${condition(where)};`,
  );
}

/** Deletes the rows that match. The guards still apply: a permanent record stays. */
export function ownerDelete(
  table: string,
  where: Record<string, string | number | (string | number)[]>,
): void {
  ownerSql(`delete from public.${name(table)} where ${condition(where)};`);
}

/** What the database answers the app's role when it writes a record table directly. */
export const NO_RIGHT = /permission denied for table/;

/**
 * What the database answers the OWNER for this statement: the error text, or "" when it was allowed.
 * Always rolled back. For showing that a guard (a trigger) holds even for the owner of the tables.
 */
export function ownerRefusal(sql: string): string {
  try {
    ownerSql(`begin;\n${sql.trim().replace(/;?$/, ";")}\nrollback;`);
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Clean-up that must not hide what a test found: errors are swallowed, the purge after the run does the rest. */
export function ownerQuiet(sql: string): void {
  try {
    ownerSql(sql);
  } catch {
    // left to the purge after the run
  }
}
