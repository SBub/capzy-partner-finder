/**
 * Helpers for the audit tests (tests/audit/*.test.ts). They run against the LOCAL database only.
 *
 * Every row they make is made-up and marked: company numbers start "ZZAUDIT", names start "Audit Test",
 * city keys start "zzaudit-", people are called "ZZAUDIT ...". Each run uses its own random marker, so two
 * runs at the same time never meet, and no test relies on a global count.
 *
 * What is removed afterwards: firms, calls, groups, search runs, facts, pages, links, and (through the
 * app's own reset_simulation function) the history rows and first-contact profiles of simulated calls.
 * What cannot be removed (the database refuses, by design): the history rows and the profile of a
 * made-up firm that a test deleted on purpose while it had history (one firm per run, in file D).
 * They stay, marked "ZZAUDIT", and match no real firm.
 *
 * Some checks need one database session of their own (a session setting, the catalog, a role switch).
 * Those go through `psql` in the local Supabase container and always end with ROLLBACK, so they leave
 * nothing behind. When the container is not there, those tests are skipped, not failed.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { db, must } from "@/lib/db";
import { currentScript, ensureSeed } from "@/lib/playbook";
import { ownerInsert, ownerQuiet, ownerUpdate } from "../setup/owner";

export const APP_ROOT = path.resolve(__dirname, "../..");
const envFile = path.join(APP_ROOT, ".env.development");
if (!process.env.SUPABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);

/**
 * The local gateway in front of the database (Kong) sometimes answers 502 "An invalid response was
 * received from the upstream server" when two test runs load it at once. That is the test machine
 * dropping a request, not the database refusing one. Such a request to this machine is sent again,
 * up to 4 times. A real answer of the database (any other status) is never retried.
 */
const AUDIT_RETRY = Symbol.for("zzaudit.fetch.retry");
if (!(globalThis as Record<symbol, unknown>)[AUDIT_RETRY]) {
  (globalThis as Record<symbol, unknown>)[AUDIT_RETRY] = true;
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    const local = /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url);
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await inner(input, init);
        if (!local || attempt >= 4 || ![502, 503, 504].includes(res.status)) return res;
      } catch (error) {
        if (!local || attempt >= 4) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
    }
  }) as typeof fetch;
}

export function assertLocalDatabase(): void {
  const url = process.env.SUPABASE_URL ?? "";
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(url)) {
    throw new Error(
      "The audit tests write rows, so they only run against the local database (SUPABASE_URL on localhost).",
    );
  }
}

export const marker = (): string => randomBytes(5).toString("hex").toUpperCase();

/** Letters only, so it survives the name normalising of the practice rule (which drops digits). */
const lettersOf = (hex: string) =>
  [...hex.toLowerCase()].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");

export type RpcResult = {
  data: unknown;
  error: { message: string; code?: string; details?: string | null; hint?: string | null } | null;
};

export type World = {
  run: string;
  cityKey: string;
  scriptVersion: number;
  firmIds: string[];
  firm: (o?: {
    label?: string;
    placeId?: string | null;
    domain?: string | null;
    onCompaniesHouse?: boolean;
    size?: string;
  }) => Promise<{ id: string; companyNumber: string | null; name: string }>;
  /**
   * Two companies of one practice, as a search leaves them: the same office address and a shared director.
   * With `keyed` (default) both also carry the practice key the app would save (the smaller id), so a
   * `refreshPracticeKeys` run by anyone else at the same time works out the very same key and wipes nothing.
   */
  sisters: (o?: { keyed?: boolean }) => Promise<[{ id: string }, { id: string }]>;
  inPool: (firmIds: string[]) => Promise<void>;
  startCall: (
    firmId: string,
    actor: string,
    o?: { simulated?: boolean; scriptVersion?: number },
  ) => Promise<RpcResult>;
  saveResult: (
    callId: string,
    actor: string,
    result: string,
    extra?: Record<string, unknown>,
  ) => Promise<RpcResult>;
  status: (firmId: string) => Promise<{
    status: string;
    reserved_by: string | null;
    reserved_until: string | null;
    notes_missing: boolean;
    callback_owner: string | null;
  }>;
  /** Puts a made-up firm back to "new, nobody holds it" and removes its calls. Only for firms of this world. */
  release: (firmId: string) => Promise<void>;
  cleanup: () => Promise<void>;
};

export async function makeWorld(): Promise<World> {
  assertLocalDatabase();
  await ensureSeed();
  const run = marker();
  const cityKey = `zzaudit-${run.toLowerCase()}`;
  const firmIds: string[] = [];
  const scriptVersion = (await currentScript()).version;

  /**
   * Removes the simulated calls of these made-up firms together with their history rows and their
   * "profile at first contact", through the app's own function for that (reset_simulation), so a
   * test run does not leave hundreds of permanent rows behind. The function works on the firms of a
   * group, so the firms are put in a demo group of this run first. Statuses that came from those
   * calls go back to "new".
   */
  let binId: string | null = null;
  const binned = new Set<string>();
  const forget = async (ids: string[]) => {
    if (!binId) {
      const rules = must(
        await db().from("list_rules_version").select("version").order("version").limit(1).single(),
      ) as { version: number };
      binId = ownerInsert<{ id: string }>("firm_group", {
        city_key: `${cityKey}-bin`,
        seq: 1,
        rules_version: rules.version,
        is_demo: true,
        created_by: "ZZAUDIT clean-up",
      })[0].id;
    }
    const fresh = ids.filter((id) => !binned.has(id));
    if (fresh.length > 0) {
      ownerInsert(
        "group_member",
        fresh.map((firm_id, i) => ({
          group_id: binId,
          firm_id,
          position: binned.size + i + 1,
          slot: "solo",
          reason: "made-up, clean-up only",
        })),
      );
      for (const id of fresh) binned.add(id);
    }
    must(await db().rpc("reset_simulation", { p_group_id: binId }));
  };

  const world: World = {
    run,
    cityKey,
    scriptVersion,
    firmIds,
    async firm(o = {}) {
      const n = marker();
      const onCh = o.onCompaniesHouse ?? true;
      const name = `Audit Test ${o.label ?? "Firm"} ${n}`;
      const companyNumber = onCh ? `ZZAUDIT${n}` : null;
      const row = must(
        await db()
          .from("firm")
          .insert({
            name,
            company_number: companyNumber,
            google_place_id:
              o.placeId === undefined ? (onCh ? null : `ZZAUDIT-PLACE-${n}`) : o.placeId,
            website_domain: o.domain ?? null,
            legal_form: onCh ? "ltd" : null,
            size_label: o.size ?? "solo",
          })
          .select("id")
          .single(),
      ) as { id: string };
      firmIds.push(row.id);
      return { id: row.id, companyNumber, name };
    },
    async sisters(o = {}) {
      const n = marker();
      const a = await world.firm({ label: "Sister One" });
      const b = await world.firm({ label: "Sister Two" });
      const address_key = `zzaudit-${n.toLowerCase()}|1 made-up street`;
      must(
        await db()
          .from("firm_office")
          .insert(
            [a, b].map((f) => ({
              firm_id: f.id,
              postcode: "ZZAUDIT",
              address_key,
              source: "companies_house",
            })),
          ),
      );
      const person = [{ name: `ZZAUDIT, Person ${lettersOf(n)}`, role: "director" }];
      must(
        await db()
          .from("fact")
          .insert(
            [a, b].map((f) => ({
              firm_id: f.id,
              key: "ch.officers",
              status: "found",
              value: person,
              source: "companies_house",
              source_url: "https://registry.example/made-up",
              fetched_at: new Date().toISOString(),
            })),
          ),
      );
      if (o.keyed !== false) {
        const key = [a.id, b.id].sort()[0];
        must(await db().from("firm").update({ practice_key: key }).in("id", [a.id, b.id]));
      }
      return [a, b];
    },
    async inPool(ids) {
      must(
        await db()
          .from("pool_member")
          .insert(ids.map((firm_id) => ({ city_key: cityKey, firm_id }))),
      );
    },
    async startCall(firmId, actor, o = {}) {
      return (await db().rpc("start_call", {
        p_firm_id: firmId,
        p_actor: actor,
        p_script_version: o.scriptVersion ?? scriptVersion,
        p_number_checked: true,
        p_recording: "agreed",
        p_is_simulated: o.simulated ?? true,
      })) as RpcResult;
    },
    async saveResult(callId, actor, result, extra = {}) {
      return (await db().rpc("record_result", {
        p_call_id: callId,
        p_actor: actor,
        p_result: result,
        ...extra,
      })) as RpcResult;
    },
    async status(firmId) {
      return must(
        await db()
          .from("firm_status")
          .select("status, reserved_by, reserved_until, notes_missing, callback_owner")
          .eq("firm_id", firmId)
          .single(),
      ) as Awaited<ReturnType<World["status"]>>;
    },
    async release(firmId) {
      if (!firmIds.includes(firmId))
        throw new Error("release() is only for firms made by this test");
      await forget([firmId]);
      ownerUpdate(
        "firm_status",
        { reserved_by: null, reserved_until: null, notes_missing: false },
        { firm_id: firmId },
      );
    },
    async cleanup() {
      // Best effort and never throws: a clean-up problem must not hide what a test found.
      const quiet = async (work: () => PromiseLike<{ error: { message: string } | null }>) => {
        try {
          await work();
        } catch {
          // left behind, marked ZZAUDIT
        }
      };
      try {
        const alive = must(await db().from("firm").select("id").in("id", firmIds)) as {
          id: string;
        }[];
        if (alive.length > 0) await forget(alive.map((f) => f.id));
      } catch {
        // the history rows of this run stay behind, marked ZZAUDIT
      }
      ownerQuiet(
        `delete from public.firm_group where city_key = '${cityKey}' or city_key like '${cityKey}-%'`,
      );
      await quiet(() => db().from("search_run").delete().eq("city_key", cityKey));
      await quiet(() => db().from("search_run").delete().like("city_key", `${cityKey}-%`));
      for (let i = 0; i < firmIds.length; i += 50) {
        const ids = firmIds.slice(i, i + 50);
        await quiet(() => db().from("firm").delete().in("id", ids));
      }
      firmIds.length = 0;
    },
  };
  return world;
}

/** Runs `count` jobs started together and waits for all of them. */
export const together = <T>(count: number, job: (i: number) => PromiseLike<T>): Promise<T[]> =>
  Promise.all(Array.from({ length: count }, (_, i) => job(i)));

// ---- one database session of our own ------------------------------------------------------

const CONTAINER = process.env.AUDIT_DB_CONTAINER ?? "supabase_db_app";

function runPsql(sql: string): { ok: boolean; out: string } {
  const res = spawnSync(
    "docker",
    ["exec", "-i", CONTAINER, "sh", "-c", "psql -U postgres -X -q -A -t 2>&1"],
    {
      input: sql,
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  // Errors are printed in place, between the answers, so a test can see which statement was refused.
  return { ok: res.status === 0 && !res.error, out: `${res.stdout ?? ""}` };
}

/** True when the local database container can be reached with psql. */
export const HAS_PSQL: boolean = (() => {
  try {
    const probe = runPsql("select 'audit-probe-ok';");
    return probe.ok && probe.out.includes("audit-probe-ok");
  } catch {
    return false;
  }
})();

/**
 * Runs the statements in ONE new session, as the role the app uses (service_role), inside a
 * transaction that is always rolled back. Every statement runs even if an earlier one failed.
 * Returns everything printed, errors included ("ERROR:  ...").
 */
export function inRolledBackSession(
  sql: string,
  role: "service_role" | "anon" | "authenticated" | "postgres" = "service_role",
): string {
  const setRole = role === "postgres" ? "" : `set local role ${role};`;
  return runPsql(`\\set ON_ERROR_ROLLBACK on\nbegin;\n${setRole}\n${sql}\nrollback;\n`).out;
}

/** The lines printed by `select 'TAG ' || ...` statements, without the tag. */
export const tagged = (out: string, tag: string): string[] =>
  out
    .split("\n")
    .filter((line) => line.startsWith(`${tag} `) || line === tag)
    .map((line) => line.slice(tag.length).trim());

/**
 * One new database session that runs at the same time as the caller (not rolled back, role
 * service_role). For races that need a transaction held open: the statements may contain begin,
 * pg_sleep and commit. Resolves with everything printed, errors included.
 */
export function inOwnSession(sql: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn("docker", [
      "exec",
      "-i",
      CONTAINER,
      "sh",
      "-c",
      "psql -U postgres -X -q -A -t 2>&1",
    ]);
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    child.on("close", () => resolve(out));
    child.on("error", () => resolve(out));
    child.stdin.end(`set role service_role;\n${sql}\n`);
  });
}
