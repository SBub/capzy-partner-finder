/**
 * Runs a search as small steps that can stop and continue.
 * - Progress is saved in search_run.step and search_run.progress after every piece of work.
 * - One worker at a time: a worker takes a lease (lease_owner, lease_until) with one conditional UPDATE.
 *   (the database function claim_search_run). A second call finds the lease taken and returns without working. A crashed worker's lease runs out.
 * - Every save checks we still own the lease, so a worker that lost it stops instead of writing twice.
 */
import { randomUUID } from "node:crypto";
import { db, must } from "@/lib/db";
import { RetryLater } from "@/lib/sources/http";
import type { City } from "@/lib/sources/postcodes";
import { SEARCH_SETTINGS } from "./settings";

export type Progress = {
  /** Plain words for the screen. */
  text?: string;
  errors?: number;
  lastError?: string;
  city?: City;
  ch?: { term: number; sic: number; start: number; read: number; inCity: number; outside: number };
  people?: { after: string | null; done: number };
  clients?: { after: string | null; done: number; total: number };
  dormant?: { firms: string[] | null; i: number; offset: number; found: string[]; checked: number };
  places?: {
    q: number;
    page: number;
    token: string | null;
    seen: number;
    merged: number;
    possible: number;
    added: number;
    withWebsite: string[];
    /** Taken from an earlier search of the same area, not asked again. */ reused?: boolean;
  };
  extract?: {
    queue: string[] | null;
    i: number;
    ok: number;
    failed: number;
    lastReason?: string;
    /** Read within the last days, so not read again. */
    recent?: number;
    /** robots.txt does not allow reading. */
    blocked?: number;
  };
  /** Billable Google requests made by this search. */
  google?: { textSearch: number; details: number };
  /** Finding websites of Companies House firms by web search, each proven on the site's own pages. */
  find?: {
    queue: string[] | null;
    i: number;
    /** Searched for in the last days, so not asked again. */
    recent: number;
    searches: number;
    /** What OpenRouter charged for the searches, in US dollars. */
    costUsd: number;
    sitesRead: number;
    /** Firms without a proven site whose likely site refused to be read: its address is kept for a person. */
    unreadKept?: number;
    /** Lookups on Google by name and registered postcode for firms left without a site or listing, and listings found. */
    placeLookups?: number;
    placesFound?: number;
    /** The setting findWebsites.methodSince this list was made with. */
    method?: string;
    /** Of those, websites that gave no page: blocked by robots.txt or by the site, timed out, or empty. */
    unreadable?: number;
    /** Proven websites that came from the map listing of the firm or its practice, not from the web search. */
    viaListing?: number;
    /** Firms that got a proven website, by the kind of proof. */
    proven: { company_number: number; postcode_and_name: number; full_name: number };
    discarded: number;
    withWebsite: string[];
  };
  link?: {
    /** A website that printed another company's number: the match was undone. */
    rejected?: number;
    /** "Possible duplicate" pairs joined because the listing's website names the company. */
    byName?: number;
    queue: string[] | null;
    i: number;
    /** Google-only records joined to a Companies House firm already saved. */
    merged: number;
    /** Google-only records that became a Companies House firm fetched by its number. */
    upgraded: number;
    /** Firms whose website shows a company number. */
    withNumber: number;
    possible: number;
    /** A number was found but we could not be sure it is this firm's (closed company, or several numbers). */
    unsure: number;
  };
};

export type Run = {
  id: string;
  city_key: string;
  city_label: string;
  status: "running" | "done" | "failed";
  step: string;
  progress: Progress;
  missing_sources: string[];
  error: string | null;
};

export type Ctx = {
  run: Run;
  /** The saved progress. Steps change it and call save(). */
  p: Progress;
  /** Clock time (ms) until which an outside request may still wait and retry: a little after the call should stop taking new work. */
  deadline: number;
  timeLeft(): number;
  /** True when the step should stop and return "more". Never true on its first use in a call, so every call does at least one piece of work. */
  outOfTime(): boolean;
  save(text?: string): Promise<void>;
  update(patch: Partial<Pick<Run, "missing_sources">>): Promise<void>;
};

/** "more" = out of time, call again. "next" = this step is finished. */
export type Step = (ctx: Ctx) => Promise<"more" | "next">;

/** A problem that trying again will not fix. The search ends as "failed" with this message. */
export class Fatal extends Error {}
class LostLease extends Error {}

export async function loadRun(runId: string): Promise<Run> {
  const rows = must(await db().from("search_run").select("*").eq("id", runId)) as Run[];
  if (!rows.length) throw new Error("search run not found");
  return rows[0];
}

export async function runSteps(
  steps: [name: string, step: Step][],
  runId: string,
  budgetMs: number,
): Promise<Run> {
  const owner = randomUUID();
  const deadline = Date.now() + budgetMs;
  const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();

  const claimed = must(
    await db().rpc("claim_search_run", {
      p_run_id: runId,
      p_owner: owner,
      p_seconds: Math.round(SEARCH_SETTINGS.leaseMs / 1000),
    }),
  ) as Run[];
  if (!claimed.length) return loadRun(runId); // finished, failed, or another worker is on it

  const run = claimed[0];
  const write = async (patch: Record<string, unknown>) => {
    const rows = must(
      await db()
        .from("search_run")
        .update({ ...patch, heartbeat_at: iso() })
        .eq("id", run.id)
        .eq("lease_owner", owner)
        .select("id"),
    ) as unknown[];
    if (!rows.length) throw new LostLease();
    Object.assign(run, patch);
  };
  const free = { lease_owner: null, lease_until: null };
  let worked = false;
  const ctx: Ctx = {
    run,
    p: run.progress ?? {},
    deadline: deadline + 10_000,
    timeLeft: () => deadline - Date.now(),
    outOfTime: () => {
      if (!worked) return !(worked = true);
      return Date.now() >= deadline;
    },
    save: async (text) => {
      if (text) ctx.p.text = text;
      await write({ progress: ctx.p, lease_until: iso(SEARCH_SETTINGS.leaseMs) });
    },
    update: (patch) => write(patch),
  };

  try {
    for (;;) {
      const i = steps.findIndex(([name]) => name === run.step);
      if (i < 0) throw new Fatal(`Unknown search step "${run.step}"`);
      const result = await steps[i][1](ctx);
      ctx.p.errors = 0;
      delete ctx.p.lastError;
      if (result === "more") break;
      if (i + 1 >= steps.length) {
        ctx.p.text = ctx.p.text ?? "Search finished";
        await write({ status: "done", step: "done", finished_at: iso(), progress: ctx.p, ...free });
        return run;
      }
      await write({
        step: steps[i + 1][0],
        progress: ctx.p,
        lease_until: iso(SEARCH_SETTINGS.leaseMs),
      });
      if (ctx.timeLeft() <= 0) break;
    }
    await write({ progress: ctx.p, ...free });
  } catch (e) {
    if (e instanceof LostLease) return loadRun(runId);
    const message = e instanceof Error ? e.message : String(e);
    try {
      if (e instanceof RetryLater) {
        ctx.p.text = `Paused: ${message}`;
        await write({ progress: ctx.p, ...free });
      } else {
        ctx.p.errors = (ctx.p.errors ?? 0) + 1;
        ctx.p.lastError = message;
        if (e instanceof Fatal || ctx.p.errors >= SEARCH_SETTINGS.maxStepErrors) {
          await write({
            status: "failed",
            error: message,
            finished_at: iso(),
            progress: ctx.p,
            ...free,
          });
        } else {
          await write({ progress: ctx.p, ...free });
        }
      }
    } catch (inner) {
      if (!(inner instanceof LostLease)) throw inner;
    }
  }
  return loadRun(runId);
}
