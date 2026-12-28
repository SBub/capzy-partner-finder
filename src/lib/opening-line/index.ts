/**
 * One opening line per list firm, written from a quote on the firm's own website.
 *
 * Stored as a website fact (`web.opening_line`): the value is the line, the quote is the passage
 * of the saved page it was written from. So the database rule for every website fact applies: the
 * quote must be an exact piece of a saved page of the same firm. A firm with no saved page, or
 * with nothing suitable on its pages, gets no line, and the screens show the script without one.
 *
 * Only firms on a list get a line: that bounds the cost to the firms someone is about to phone.
 */
import { db, must } from "../db";
import type { ModelClient } from "../extract/model";
import type { SavedPage } from "../extract/verify";
import { FACT } from "../facts";
import { generateOpeningLine, openingLineModel, type Generated } from "./generate";

export { verifyOpeningLine } from "./verify";
export { generateOpeningLine, OPENING_LINE_PROMPT } from "./generate";

export type OpeningLineOutcome =
  /** A line (or "nothing suitable") is already saved, and replacing was not asked for. */
  | { firmId: string; kind: "already" }
  | { firmId: string; kind: "no_pages" }
  | ({ firmId: string; saved: boolean } & Generated);

export type OpeningLineDeps = {
  /** Replaces the real model in tests. */
  model?: ModelClient;
  /** Nothing is saved. */
  dryRun?: boolean;
  /** Also writes for firms that already have an answer; the old one is kept as replaced. */
  replace?: boolean;
};

type PageRow = { id: string; url: string; content_text: string; fetched_at: string };

/** The pages of the latest reading of the firm's website, as they were saved. */
async function latestPages(firmId: string): Promise<{ pages: SavedPage[]; fetchedAt: string }> {
  const rows = must(
    await db()
      .from("page_snapshot")
      .select("id, url, content_text, fetched_at")
      .eq("firm_id", firmId)
      .order("fetched_at", { ascending: false })
      .order("id"),
  ) as PageRow[];
  const latest = rows.filter((r) => r.fetched_at === rows[0].fetched_at);
  return {
    pages: latest.map((r, i) => ({
      number: i + 1,
      url: r.url,
      snapshotId: r.id,
      text: r.content_text,
    })),
    fetchedAt: rows[0]?.fetched_at ?? "",
  };
}

/**
 * Writes the opening line of one firm, unless it has one. Safe to repeat: the saved answer, a line
 * or "nothing suitable", is found first and nothing is asked again. A model that could not be
 * reached saves nothing, so the next run tries again.
 */
export async function writeOpeningLine(
  firmId: string,
  deps: OpeningLineDeps = {},
): Promise<OpeningLineOutcome> {
  const facts = must(
    await db()
      .from("fact")
      .select("key, status, value, quote")
      .eq("firm_id", firmId)
      .in("key", [FACT.webOpeningLine, FACT.webFinanceOffer])
      .is("superseded_at", null)
      .is("removed_at", null),
  ) as { key: string; status: string; value: unknown; quote: string | null }[];
  if (!deps.replace && facts.some((f) => f.key === FACT.webOpeningLine))
    return { firmId, kind: "already" };

  const { pages, fetchedAt } = await latestPages(firmId);
  if (pages.length === 0) return { firmId, kind: "no_pages" };

  const model = deps.model ?? openingLineModel();
  if (!model)
    return {
      firmId,
      saved: false,
      kind: "error",
      reason: "OPENROUTER_API_KEY is not set, so no opening line was written",
      costUsd: 0,
      attempts: 0,
    };
  const finance = facts.find(
    (f) => f.key === FACT.webFinanceOffer && f.status === "found" && f.value === true,
  );
  const result = await generateOpeningLine(
    pages,
    { seed: firmId, helpsRaiseFinance: !!finance, financeQuote: finance?.quote },
    model,
  );
  if (deps.dryRun || result.kind === "error") return { firmId, saved: false, ...result };

  const firm = must(
    await db().from("firm").select("id, size_label").eq("id", firmId).maybeSingle(),
  ) as { id: string; size_label: string } | null;
  if (!firm) return { firmId, saved: false, ...result };
  const fact =
    result.kind === "line"
      ? {
          key: FACT.webOpeningLine,
          status: "found",
          value: result.line,
          source_url: result.page.url,
          quote: result.quote,
          page_snapshot_id: result.page.snapshotId,
        }
      : {
          key: FACT.webOpeningLine,
          status: "not_found",
          value: null,
          source_url: pages[0].url,
          quote: null,
          page_snapshot_id: null,
        };
  // The same function that saves every other website answer: the old answer is marked as replaced,
  // and the database checks the quote against the saved page once more.
  must(
    await db().rpc("save_website_facts", {
      p_firm_id: firmId,
      // The date of the fact is the date the page was fetched, not today.
      p_facts: [{ ...fact, fetched_at: fetchedAt }],
      p_size_label: firm.size_label,
    }),
  );
  return { firmId, saved: true, ...result };
}

/** The firms on the lists of a city (every list of every city when none is named), in list order. */
export async function listFirmIds(cityKey?: string): Promise<string[]> {
  let groups = db()
    .from("firm_group")
    .select("id, city_key, seq")
    .eq("is_demo", false)
    .order("city_key")
    .order("seq");
  if (cityKey) groups = groups.eq("city_key", cityKey);
  const groupRows = must(await groups) as { id: string }[];
  const ids: string[] = [];
  for (const group of groupRows) {
    const members = must(
      await db().from("group_member").select("firm_id").eq("group_id", group.id).order("position"),
    ) as { firm_id: string }[];
    for (const m of members) if (!ids.includes(m.firm_id)) ids.push(m.firm_id);
  }
  return ids;
}

export type OpeningLinesStep = {
  /** Firms that got an answer in this call: a line, or "nothing suitable". */
  written: number;
  /** List firms still waiting: they have saved pages and no answer yet. 0 means the step is finished. */
  left: number;
  costUsd: number;
};

/**
 * The step of the city search that writes the opening lines, for the firms on the city's lists.
 * Does about `budgetMs` of work and says how many firms are left, so the caller asks again until
 * none is. Repeating it is safe and free once every list firm has an answer.
 */
export async function writeOpeningLinesStep(
  cityKey: string,
  budgetMs: number,
  deps: OpeningLineDeps = {},
): Promise<OpeningLinesStep> {
  const deadline = Date.now() + budgetMs;
  const firmIds = await listFirmIds(cityKey);
  const step: OpeningLinesStep = { written: 0, left: 0, costUsd: 0 };
  let stopped = false;
  for (const firmId of firmIds) {
    if (stopped || (step.written > 0 && Date.now() >= deadline)) {
      // Out of time or the model is down: count who is still waiting, ask nobody.
      if (await isWaiting(firmId)) step.left += 1;
      continue;
    }
    const outcome = await writeOpeningLine(firmId, { ...deps, replace: false });
    if (outcome.kind === "already" || outcome.kind === "no_pages") continue;
    step.costUsd += outcome.costUsd;
    if (outcome.kind === "error") {
      // The model could not be asked. Stop for now; this firm and the rest stay waiting.
      stopped = true;
      step.left += 1;
    } else if (outcome.saved) step.written += 1;
  }
  // A model that cannot be reached must not keep the caller asking for ever.
  if (stopped && step.written === 0) step.left = 0;
  return step;
}

async function isWaiting(firmId: string): Promise<boolean> {
  const has = must(
    await db()
      .from("fact")
      .select("key")
      .eq("firm_id", firmId)
      .eq("key", FACT.webOpeningLine)
      .is("superseded_at", null),
  ) as unknown[];
  if (has.length > 0) return false;
  const pages = must(
    await db().from("page_snapshot").select("id").eq("firm_id", firmId).limit(1),
  ) as unknown[];
  return pages.length > 0;
}
