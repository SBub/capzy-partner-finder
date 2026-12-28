import { describe, expect, it } from "vitest";
import { estimateClients, related, type CompanyAtAddress } from "./clients";
import { estimateFacts } from "./steps";

const firm = { number: "00000001", name: "EXAMPLE ACCOUNTING LIMITED", people: ["SAMPLE, Alex"] };
const co = (n: number, sic: string[], name = `EXAMPLE CLIENT ${n} LIMITED`): CompanyAtAddress => ({
  number: String(n).padStart(8, "0"),
  name,
  sicCodes: sic,
});

describe("client estimate", () => {
  it("counts trading companies at the address and maps them to sectors", () => {
    const est = estimateClients(firm, [
      co(2, ["41201"]),
      co(3, ["56101", "56302"]),
      co(4, ["64209"]),
      co(5, ["47110", "49410"]),
    ]);
    if (est.shared) throw new Error("should not be shared");
    expect(est.total).toBe(4);
    expect(est.inSectors.total).toBe(3); // the holding company is a client, but in none of the sectors
    expect(est.inSectors.bySector.construction).toBe(1);
    expect(est.inSectors.bySector.hospitality).toBe(1); // two codes, one sector, counted once
    expect(est.inSectors.bySector.retail).toBe(1);
    expect(est.inSectors.bySector.transport_logistics).toBe(1);
    expect(est.inSectors.bySector.recruitment).toBe(0);
  });
  it("leaves out the firm itself, dormant companies and its own linked accounting companies", () => {
    const linked = co(6, ["69201"], "EXAMPLE ACCOUNTING PAYROLL LIMITED");
    const est = estimateClients(
      firm,
      [co(1, ["69201"]), co(2, ["41201"]), co(3, ["99999"]), co(4, ["43210"]), linked],
      new Map([[linked.number, ["SAMPLE, Alex"]]]),
      new Set([co(4, []).number]), // last accounts say dormant
    );
    if (est.shared) throw new Error("should not be shared");
    expect(est.clients.map((c) => c.number)).toEqual(["00000002"]);
    expect(est.otherAccountingFirms).toBe(0);
  });
  it("another accounting firm with no common person makes it a shared office", () => {
    const est = estimateClients(
      firm,
      [co(2, ["41201"]), co(7, ["69202"], "SAMPLE BOOKKEEPING LIMITED")],
      new Map([["00000007", ["OTHER, Sam"]]]),
    );
    expect(est).toMatchObject({
      shared: true,
      reason: "other_accounting_firms",
      otherAccountingFirms: 1,
    });
  });
  it("an accounting firm we know nothing about counts as a stranger", () => {
    expect(estimateClients(firm, [co(7, ["69203"], "SAMPLE TAX LIMITED")]).shared).toBe(true);
  });
  it("a very large number of companies makes it a shared office", () => {
    const many = Array.from({ length: 6 }, (_, i) => co(100 + i, ["47110"]));
    const limit = { maxOtherAccountingFirms: 0, maxCompaniesAtAddress: 5 };
    expect(estimateClients(firm, many, new Map(), new Set(), limit)).toMatchObject({
      shared: true,
      reason: "too_many_companies",
      companiesAtAddress: 6,
    });
    expect(estimateClients(firm, many.slice(0, 5), new Map(), new Set(), limit).shared).toBe(false);
  });
  it("links firms by a common person or by ownership", () => {
    expect(
      related(
        { name: "A LTD", people: ["SAMPLE, Alex"] },
        { name: "B LTD", people: ["Sample, Alex"] },
      ),
    ).toBe(true);
    expect(
      related(
        { name: "EXAMPLE HOLDINGS LTD", people: [] },
        { name: "B LTD", people: ["Example Holdings Limited"] },
      ),
    ).toBe(true);
    expect(
      related(
        { name: "A LTD", people: ["SAMPLE, Alex"] },
        { name: "B LTD", people: ["OTHER, Sam"] },
      ),
    ).toBe(false);
    expect(related({ name: "A LTD", people: [] }, { name: "B LTD", people: [] })).toBe(false);
  });
});

describe("facts saved from an estimate", () => {
  const at = "2026-01-01T00:00:00.000Z";
  it("a normal address: estimate facts flagged as estimates, with a link to the list", () => {
    const facts = estimateFacts(
      "firm-1",
      "ZZ1 2AB",
      estimateClients(firm, [co(2, ["41201"]), co(3, ["64209"])]),
      at,
      "sic_code",
    );
    const byKey = Object.fromEntries(facts.map((f) => [f.key, f]));
    expect(byKey["address.shared_office"].value).toMatchObject({
      shared: false,
      companiesAtAddress: 2,
    });
    expect(byKey["estimate.clients"]).toMatchObject({
      status: "found",
      value: 2,
      is_estimate: true,
    });
    expect(byKey["estimate.clients_in_sectors"]).toMatchObject({
      status: "found",
      is_estimate: true,
    });
    expect(byKey["estimate.clients_in_sectors"].value).toMatchObject({
      total: 1,
      dormantCheck: "sic_code",
    });
    for (const f of facts) {
      expect(f.source_url).toContain("registeredOfficeAddress=ZZ1%202AB");
      expect(f.fetched_at).toBe(at);
    }
  });
  it("a shared office: the flag is saved and NO client estimate", () => {
    const facts = estimateFacts(
      "firm-1",
      "ZZ1 2AB",
      estimateClients(firm, [co(2, ["41201"]), co(7, ["69201"])]),
      at,
      "sic_code",
    );
    const byKey = Object.fromEntries(facts.map((f) => [f.key, f]));
    expect(byKey["address.shared_office"].value).toMatchObject({
      shared: true,
      reason: "other_accounting_firms",
    });
    expect(byKey["estimate.clients"]).toMatchObject({ status: "not_found", value: null });
    expect(byKey["estimate.clients_in_sectors"]).toMatchObject({
      status: "not_found",
      value: null,
    });
  });
  it("no other company at the address: no estimate, not a zero", () => {
    const facts = estimateFacts("firm-1", "ZZ1 2AB", estimateClients(firm, []), at, "sic_code");
    expect(facts.find((f) => f.key === "estimate.clients")).toMatchObject({ status: "not_found" });
  });
});
