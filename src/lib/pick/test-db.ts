/** Helpers for tests that use the local database. Every row made here is made-up and is deleted again. */
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { db, must } from "../db";
import { ownerQuiet } from "../../../tests/setup/owner";

export function loadTestEnv(): void {
  if (!process.env.SUPABASE_URL && existsSync(".env.development"))
    process.loadEnvFile(".env.development");
}

export function testId(): string {
  return randomBytes(5).toString("hex").toUpperCase();
}

export type TestWorld = {
  cityKey: string;
  firmIds: string[];
  firm: (o?: {
    name?: string;
    size?: "solo" | "small_team" | "not_confirmed";
    legalForm?: string | null;
    domain?: string | null;
    onCompaniesHouse?: boolean;
  }) => Promise<string>;
  fact: (
    firmId: string,
    key: string,
    value: unknown,
    o?: {
      status?: "found" | "not_found";
      source?: string;
      isEstimate?: boolean;
      sourceUrl?: string | null;
    },
  ) => Promise<string>;
  /** A firm that passes every check of the list. */
  goodFirm: (o?: {
    size?: "solo" | "small_team";
    estimate?: number | null;
    clients?: number;
    sectors?: string[];
    name?: string;
    phone?: boolean;
  }) => Promise<string>;
  cleanup: () => Promise<void>;
};

export function testWorld(): TestWorld {
  loadTestEnv();
  const run = testId();
  const cityKey = `zz-test-place-${run.toLowerCase()}`;
  const firmIds: string[] = [];
  const now = new Date().toISOString();

  const world: TestWorld = {
    cityKey,
    firmIds,
    async firm(o = {}) {
      const n = testId();
      const onCh = o.onCompaniesHouse ?? true;
      const row = must(
        await db()
          .from("firm")
          .insert({
            name: o.name ?? `Zz Made-Up Practice ${n}`,
            company_number: onCh ? `TEST${n}` : null,
            google_place_id: onCh ? null : `TEST${n}`,
            website_domain:
              o.domain === undefined ? `made-up-${n.toLowerCase()}.example` : o.domain,
            legal_form: o.legalForm === undefined ? (onCh ? "ltd" : null) : o.legalForm,
            size_label: o.size ?? "not_confirmed",
          })
          .select("id")
          .single(),
      ) as { id: string };
      firmIds.push(row.id);
      must(await db().from("pool_member").insert({ city_key: cityKey, firm_id: row.id }));
      return row.id;
    },
    async fact(firmId, key, value, o = {}) {
      const row = must(
        await db()
          .from("fact")
          .insert({
            firm_id: firmId,
            key,
            value,
            status: o.status ?? "found",
            is_estimate: o.isEstimate ?? key.startsWith("estimate."),
            source:
              o.source ??
              (key.startsWith("estimate.") || key.startsWith("address.")
                ? "derived"
                : "companies_house"),
            source_url:
              o.sourceUrl === undefined ? "https://registry.example/made-up" : o.sourceUrl,
            fetched_at: now,
          })
          .select("id")
          .single(),
      ) as { id: string };
      return row.id;
    },
    async goodFirm(o = {}) {
      const id = await world.firm({ size: o.size ?? "solo", name: o.name });
      await world.fact(id, "ch.status", { status: "active", type: "ltd" });
      const page = must(
        await db()
          .from("page_snapshot")
          .insert({
            firm_id: id,
            url: "https://made-up.example/",
            content_text:
              "We are a made-up accounting practice. We help builders. Call 01632 960000.",
            content_hash: "x",
          })
          .select("id")
          .single(),
      ) as { id: string };
      const web = {
        source: "website",
        source_url: "https://made-up.example/",
        page_snapshot_id: page.id,
        fetched_at: now,
        firm_id: id,
        status: "found",
      };
      must(
        await db()
          .from("fact")
          .insert({
            ...web,
            key: "web.is_accounting_practice",
            value: true,
            quote: "We are a made-up accounting practice.",
          }),
      );
      // 01632 960xxx is a range kept for made-up numbers.
      if (o.phone !== false)
        must(
          await db()
            .from("fact")
            .insert({
              ...web,
              key: "web.phone",
              value: "01632 960000",
              quote: "Call 01632 960000.",
            }),
        );
      if (o.sectors && o.sectors.length > 0) {
        must(
          await db()
            .from("fact")
            .insert({
              ...web,
              key: "web.sectors",
              quote: "We help builders.",
              value: o.sectors.map((sector) => ({
                sector,
                quote: "We help builders.",
                url: "https://made-up.example/",
                page_snapshot_id: page.id,
              })),
            }),
        );
      }
      if (o.estimate !== undefined && o.estimate !== null) {
        await world.fact(id, "estimate.clients_in_sectors", {
          total: o.estimate,
          bySector: { construction: o.estimate },
        });
        await world.fact(id, "estimate.clients", o.clients ?? o.estimate * 2);
        await world.fact(id, "address.shared_office", {
          shared: false,
          companiesAtAddress: o.clients ?? o.estimate * 2,
        });
      }
      return id;
    },
    async cleanup() {
      // What the app's role may remove is removed here. A firm that was called (in a list with a
      // call, or with a permanent record pointing at it) is refused by the database and left to the
      // purge after the run (scripts/test-purge.sh).
      ownerQuiet(`delete from public.firm_group where city_key = '${cityKey}'`);
      for (const id of firmIds) await db().from("firm").delete().eq("id", id);
      firmIds.length = 0;
    },
  };
  return world;
}
