import type { ExtractFirm } from "../contracts";
import { db, must } from "../db";
import { FACT } from "../facts";
import { websiteForFirm } from "../search/website";
import { fetchSitePages, isPublicHostname, isSameDomain, type SiteResult } from "./fetch-pages";
import { buildUserMessage, openRouterModelClient, SYSTEM_PROMPT, type ModelClient } from "./model";
import { countDirectorsOrPartners, decideSize, type SizeDecision } from "./size";
import { sha256 } from "./text";
import {
  parseModelText,
  PRACTICE_NAME_KEY,
  verifyAnswer,
  type FactDraft,
  type SavedPage,
} from "./verify";

export type ExtractDeps = {
  /** Replaces the real model in tests. */
  model?: ModelClient;
  /** Replaces the real website reader in tests. */
  fetchPages?: (startUrl: string, domain: string) => Promise<SiteResult>;
  /** Replaces the live website lookup in tests. */
  lookupWebsite?: (firmId: string) => Promise<string | null>;
};

function hostOf(value: string): string | null {
  const v = value.trim().toLowerCase();
  if (!v) return null;
  try {
    return new URL(v.includes("://") ? v : `https://${v}`).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Where the firm's website starts: the saved web address when it fits the saved domain, otherwise the domain itself. */
export function websiteStart(
  websiteDomain: string | null,
  webUrl: unknown,
): { domain: string; startUrl: string } | null {
  const url =
    typeof webUrl === "string" && /^https?:\/\//i.test(webUrl.trim()) ? webUrl.trim() : null;
  const domain = (websiteDomain ? hostOf(websiteDomain) : null) ?? (url ? hostOf(url) : null);
  if (!domain || !isPublicHostname(domain)) return null;
  if (url) {
    try {
      if (isSameDomain(new URL(url).hostname, domain)) return { domain, startUrl: url };
    } catch {
      // fall through to the domain itself
    }
  }
  return { domain, startUrl: `https://${domain}/` };
}

type SourceFact = {
  key: string;
  status: string;
  value: unknown;
  source_url: string | null;
  fetched_at: string;
};
type BasisRow = {
  value: NonNullable<SizeDecision["basis"]>;
  source_url: string;
  fetched_at: string;
};

/** The size decision together with the link and date of the fact it rests on. */
export function sizeWithSource(
  firm: { company_number: string | null },
  officers: SourceFact | undefined,
  count: { value: number; source_url: string; fetched_at: string; is_estimate?: boolean } | null,
): { decision: SizeDecision; basis: BasisRow | null } {
  const decision = decideSize({
    onCompaniesHouse: firm.company_number !== null,
    activeOfficers: officers ? countDirectorsOrPartners(officers.value) : null,
    websiteCount: count ? count.value : null,
  });
  if (!decision.basis) return { decision, basis: null };
  if (decision.basis.basis === "website" && count) {
    // A count that the page does not print stays an estimate in everything built on it.
    const value = count.is_estimate
      ? { ...decision.basis, estimate: true as const }
      : decision.basis;
    return {
      decision: { ...decision, basis: value },
      basis: { value, source_url: count.source_url, fetched_at: count.fetched_at },
    };
  }
  if (decision.basis.basis === "companies_house_directors" && officers && firm.company_number) {
    const link =
      officers.source_url ??
      `https://find-and-update.company-information.service.gov.uk/company/${encodeURIComponent(firm.company_number)}/officers`;
    return {
      decision,
      basis: { value: decision.basis, source_url: link, fetched_at: officers.fetched_at },
    };
  }
  // No link to show for the basis: do not claim a size.
  return { decision: { label: "not_confirmed", basis: null }, basis: null };
}

/**
 * Works out the size label again from the facts saved now, and saves it with its basis.
 * No website is read and no model is called. Safe to call any number of times.
 */
export async function refreshSizeLabel(firmId: string): Promise<SizeDecision> {
  const firm = must(
    await db().from("firm").select("id, company_number").eq("id", firmId).maybeSingle(),
  ) as { id: string; company_number: string | null } | null;
  if (!firm) throw new Error("firm not found");
  const facts = must(
    await db()
      .from("fact")
      .select("key, status, value, source_url, fetched_at, is_estimate")
      .eq("firm_id", firmId)
      .in("key", [FACT.webAccountantCount, FACT.chOfficers])
      .eq("status", "found")
      .is("superseded_at", null)
      .is("removed_at", null),
  ) as SourceFact[];
  const countFact = facts.find((f) => f.key === FACT.webAccountantCount);
  const count =
    countFact && typeof countFact.value === "number" && countFact.source_url
      ? {
          value: countFact.value,
          source_url: countFact.source_url,
          fetched_at: countFact.fetched_at,
          is_estimate: (countFact as SourceFact & { is_estimate?: boolean }).is_estimate === true,
        }
      : null;
  const { decision, basis } = sizeWithSource(
    firm,
    facts.find((f) => f.key === FACT.chOfficers),
    count,
  );
  must(
    await db().rpc("save_size_label", {
      p_firm_id: firmId,
      p_size_label: decision.label,
      p_basis: basis,
    }),
  );
  return decision;
}

/** Same as `extractFirm`, with the outside world replaceable. Tests use this. */
export async function extractFirmWith(
  firmId: string,
  deps: ExtractDeps = {},
): Promise<{ ok: boolean; reason?: string }> {
  const firm = must(
    await db()
      .from("firm")
      .select("id, company_number, website_domain")
      .eq("id", firmId)
      .maybeSingle(),
  ) as { id: string; company_number: string | null; website_domain: string | null } | null;
  if (!firm) return { ok: false, reason: "firm not found" };

  const facts = must(
    await db()
      .from("fact")
      .select("key, status, value, source_url, fetched_at")
      .eq("firm_id", firmId)
      .in("key", [FACT.webUrl, FACT.chOfficers])
      .is("superseded_at", null)
      .is("removed_at", null),
  ) as SourceFact[];
  const webUrl = facts.find((f) => f.key === FACT.webUrl && f.status === "found")?.value;
  const officers = facts.find((f) => f.key === FACT.chOfficers && f.status === "found");

  let start = websiteStart(firm.website_domain, webUrl);
  if (!start) {
    // Nothing saved: Google's rules let us keep only the place ID, so the address is asked for now.
    const live = await (deps.lookupWebsite ?? websiteForFirm)(firmId).catch(() => null);
    start = websiteStart(null, live);
  }
  if (!start) return { ok: false, reason: "no website" };

  let model = deps.model;
  if (!model) {
    const apiKey = process.env.OPENROUTER_API_KEY?.trim();
    if (!apiKey)
      return { ok: false, reason: "OPENROUTER_API_KEY is not set, so the website was not read" };
    model = openRouterModelClient({ apiKey, model: process.env.OPENROUTER_MODEL });
  }

  const site = await (deps.fetchPages ?? fetchSitePages)(start.startUrl, start.domain);
  if (!site.ok) return { ok: false, reason: site.reason };
  if (site.pages.length === 0) return { ok: false, reason: "website could not be read: no pages" };

  // Save the pages first: every quote is checked against exactly this saved text.
  const fetchedAt = new Date().toISOString();
  const snapshots = must(
    await db()
      .from("page_snapshot")
      .insert(
        site.pages.map((p) => ({
          firm_id: firmId,
          url: p.url,
          content_text: p.text,
          content_hash: sha256(p.text),
          fetched_at: fetchedAt,
        })),
      )
      .select("id, url, content_text"),
  ) as { id: string; url: string; content_text: string }[];
  const pages: SavedPage[] = site.pages.map((p, i) => {
    const row = snapshots.find((s) => s.url === p.url && s.content_text === p.text);
    if (!row) throw new Error("a saved page could not be read back");
    return { number: i + 1, url: row.url, snapshotId: row.id, text: row.content_text };
  });

  // The one model call. It gets no tools, and nothing it returns is used before it is checked.
  const reply = await model({ system: SYSTEM_PROMPT, user: buildUserMessage(pages) });
  if (!reply.ok) return { ok: false, reason: reply.reason };
  const parsed = parseModelText(reply.text);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };

  const drafts = verifyAnswer(parsed.answer, pages);
  const countDraft = drafts.find((d) => d.key === FACT.webAccountantCount);
  const count =
    countDraft?.status === "found"
      ? {
          value: countDraft.value as number,
          source_url: countDraft.source_url,
          fetched_at: fetchedAt,
          is_estimate: countDraft.is_estimate === true,
        }
      : null;
  const { decision, basis } = sizeWithSource(firm, officers, count);
  const nameDraft = drafts.find((d) => d.key === PRACTICE_NAME_KEY);

  must(
    await db().rpc("save_extraction", {
      p_firm_id: firmId,
      p_facts: drafts.map((d) => ({ ...d, fetched_at: fetchedAt })),
      p_size_label: decision.label,
      p_size_basis: basis,
      // Only a firm without a company number takes this name; the database function enforces it.
      p_practice_name: nameDraft?.status === "found" ? (nameDraft.value as string) : null,
    }),
  );
  return { ok: true };
}

/**
 * Asks the questions again from the pages already saved for a firm: no website is fetched.
 * Only answers to questions that have no saved answer yet are written (plus those named in `again`);
 * every other fact stays as it is.
 * Used when a new question is added after a firm was read. The saved pages are the evidence either way.
 */
export async function reaskFromSavedPages(
  firmId: string,
  deps: {
    model?: ModelClient;
    again?: string[];
    /** When given, nothing but these questions is ever written, whatever else has no answer yet. */
    only?: string[];
    /** Looks at what would be written; returning false writes nothing. */
    accept?: (drafts: FactDraft[]) => boolean;
  } = {},
): Promise<{ ok: boolean; reason?: string; saved?: string[]; refused?: FactDraft[] }> {
  const firm = must(
    await db().from("firm").select("id, size_label").eq("id", firmId).maybeSingle(),
  ) as { id: string; size_label: string } | null;
  if (!firm) return { ok: false, reason: "firm not found" };
  const rows = must(
    await db()
      .from("page_snapshot")
      .select("id, url, content_text, fetched_at")
      .eq("firm_id", firmId)
      .order("fetched_at", { ascending: false })
      .order("id"),
  ) as { id: string; url: string; content_text: string; fetched_at: string }[];
  if (rows.length === 0) return { ok: false, reason: "no saved pages" };
  // The pages of the latest reading only.
  const latest = rows.filter((r) => r.fetched_at === rows[0].fetched_at);
  const pages: SavedPage[] = latest.map((r, i) => ({
    number: i + 1,
    url: r.url,
    snapshotId: r.id,
    text: r.content_text,
  }));

  const answered = must(
    await db()
      .from("fact")
      .select("key")
      .eq("firm_id", firmId)
      .like("key", "web.%")
      .is("superseded_at", null),
  ) as { key: string }[];
  const have = new Set(answered.map((f) => f.key));

  let model = deps.model;
  if (!model) {
    const apiKey = process.env.OPENROUTER_API_KEY?.trim();
    if (!apiKey)
      return { ok: false, reason: "OPENROUTER_API_KEY is not set, so the pages were not read" };
    model = openRouterModelClient({ apiKey, model: process.env.OPENROUTER_MODEL });
  }
  const reply = await model({ system: SYSTEM_PROMPT, user: buildUserMessage(pages) });
  if (!reply.ok) return { ok: false, reason: reply.reason };
  const parsed = parseModelText(reply.text);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };

  // `again` names questions to ask afresh even though an answer is saved (after their wording changed).
  const fresh = verifyAnswer(parsed.answer, pages).filter(
    (d) => !have.has(d.key) || (deps.again ?? []).includes(d.key),
  );
  const toSave = deps.only ? fresh.filter((d) => deps.only!.includes(d.key)) : fresh;
  if (toSave.length === 0) return { ok: true, saved: [] };
  if (deps.accept && !deps.accept(toSave)) return { ok: true, saved: [], refused: toSave };
  must(
    await db().rpc("save_website_facts", {
      p_firm_id: firmId,
      // The date of the fact is the date the page was fetched, not today.
      p_facts: toSave.map((d) => ({ ...d, fetched_at: rows[0].fetched_at })),
      p_size_label: firm.size_label,
    }),
  );
  return { ok: true, saved: toSave.map((d) => d.key) };
}

/** Reads the firm's own website, saves the pages, asks the fixed questions once, saves only quote-verified facts. */
export const extractFirm: ExtractFirm = (firmId) => extractFirmWith(firmId);
