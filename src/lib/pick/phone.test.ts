import { afterEach, describe, expect, it, vi } from "vitest";
import type { FactRow } from "../facts";
import { LIST_RULES_V2 } from "../playbook/script-v1";
import { SEARCH_SETTINGS } from "../search/settings";
import { fakeDb } from "./fake-db";
import {
  CALLABLE_KEY,
  callableFacts,
  livePhoneLookup,
  numberNeededFrom,
  withSavedDecisions,
  type PhoneAnswer,
} from "./phone";
import { parseListRules, type Candidate } from "./rules";

const fake = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  db: () => fake.db,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function fact(key: string, value: unknown, status: "found" | "not_found" = "found"): FactRow {
  return {
    id: key,
    firm_id: "f",
    key: key as FactRow["key"],
    status,
    value,
    is_estimate: false,
    source: "derived",
    source_url: null,
    quote: null,
    page_snapshot_id: null,
    fetched_at: "2000-01-01T00:00:00Z",
    superseded_at: null,
    removed_at: null,
    removed_reason: null,
  };
}
function candidate(id: string, estimate: number, extra: FactRow[] = []): Candidate {
  const rows = [
    fact("ch.status", { status: "active", type: "ltd" }),
    fact("ch.sic_codes", [SEARCH_SETTINGS.accountingSic[0]]),
    fact("web.is_accounting_practice", true),
    fact("estimate.clients_in_sectors", { total: estimate, bySector: { construction: estimate } }),
    fact("estimate.clients", estimate * 3),
    ...extra,
  ];
  return {
    firm: {
      id,
      name: `Made-Up Firm ${id}`,
      company_number: `TEST${id}`,
      google_place_id: null,
      website_domain: `${id}.example`,
      legal_form: "ltd",
      size_label: "solo",
    },
    facts: new Map(rows.map((r) => [r.key as string, r])),
    status: "new",
    inEarlierGroup: false,
    isExistingPartner: false,
    isDoNotContact: false,
  };
}

describe("what is saved about a phone number: our decision, never the number", () => {
  const at = new Date("2000-01-02T03:04:05Z");
  const asked = new Map<string, PhoneAnswer>([
    ["f1", { via: "map_listing", placeId: "TESTPLACE 1", requested: true }],
    ["f2", { via: "none", placeId: null, requested: false }],
    ["f3", { via: "not_checked", placeId: "TESTPLACE-3", requested: true }],
  ]);

  it("a listing with a number is 'found', no number is 'not found', and 'could not be asked' is not saved at all", () => {
    const facts = callableFacts(asked, at);
    expect(facts.map((f) => [f.firm_id, f.status, f.value])).toEqual([
      ["f1", "found", { via: "map_listing" }],
      ["f2", "not_found", { via: "none" }],
    ]);
    expect(
      facts.every(
        (f) =>
          f.key === CALLABLE_KEY &&
          f.source === "derived" &&
          f.is_estimate === false &&
          f.fetched_at === "2000-01-02T03:04:05.000Z",
      ),
    ).toBe(true);
  });

  it("the source link opens the map listing that was asked, and is empty when there was none", () => {
    const [withListing, without] = callableFacts(asked, at);
    expect(withListing.source_url).toBe(
      "https://www.google.com/maps/place/?q=place_id:TESTPLACE%201",
    );
    expect(without.source_url).toBeNull();
  });

  it("nothing in a saved fact looks like a phone number", () => {
    expect(JSON.stringify(callableFacts(asked, at))).not.toMatch(/\d{5,}/);
  });
});

describe("the number-needed list is read from saved decisions, without asking anyone", () => {
  const rules = parseListRules(LIST_RULES_V2);

  it("a saved 'no number' decision is used; a saved 'has a number' decision is asked again when a list is made", () => {
    const none = candidate("a", 50, [fact(CALLABLE_KEY, { via: "none" }, "not_found")]);
    const listed = candidate("b", 40, [fact(CALLABLE_KEY, { via: "map_listing" })]);
    const never = candidate("c", 30);
    const filled = withSavedDecisions([none, listed, never]);
    expect(filled.map((c) => c.callable)).toEqual(["none", undefined, undefined]);
    // The input is not changed.
    expect(none.callable).toBeUndefined();
  });

  it("lists the firms with a saved 'no number', best first, up to the limit; a number on the firm's own website takes it off the list", () => {
    const noNumber = (id: string, estimate: number, extra: FactRow[] = []) =>
      candidate(id, estimate, [fact(CALLABLE_KEY, { via: "none" }, "not_found"), ...extra]);
    const all = [
      noNumber("small", 10),
      noNumber("big", 90),
      noNumber("onsite", 70, [fact("web.phone", "made-up number")]),
      candidate("unknown", 60),
    ];
    expect(numberNeededFrom(all, rules, 20).map((n) => n.firmId)).toEqual(["big", "small"]);
    expect(numberNeededFrom(all, rules, 1).map((n) => n.firmId)).toEqual(["big"]);
    expect(numberNeededFrom(all, rules, 0)).toEqual([]);
  });
});

describe("asking the map listing now", () => {
  const listingAnswers = (body: unknown, status = 200) => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      requests.push(String(url));
      return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    });
    return requests;
  };
  const firms = (google_place_id: string | null) =>
    fakeDb({ firm: [{ id: "f1", google_place_id }], firm_office: [] });

  it("a firm without a map listing has no number, and nobody is asked", async () => {
    vi.stubEnv("GOOGLE_PLACES_API_KEY", "made-up-key");
    const requests = listingAnswers({});
    fake.db = firms(null);
    expect(await livePhoneLookup("f1")).toEqual({ via: "none", placeId: null, requested: false });
    expect(requests).toEqual([]);
  });

  it("without the key the answer is 'not checked', never 'no number'", async () => {
    vi.stubEnv("GOOGLE_PLACES_API_KEY", "");
    const requests = listingAnswers({});
    fake.db = firms("TESTPLACE-1");
    expect(await livePhoneLookup("f1")).toEqual({
      via: "not_checked",
      placeId: "TESTPLACE-1",
      requested: false,
    });
    expect(requests).toEqual([]);
  });

  it("a listing that shows a number: callable, and the number does not leave the function", async () => {
    vi.stubEnv("GOOGLE_PLACES_API_KEY", "made-up-key");
    listingAnswers({ id: "TESTPLACE-1", nationalPhoneNumber: "made-up number 000" });
    fake.db = firms("TESTPLACE-1");
    const answer = await livePhoneLookup("f1");
    expect(answer).toEqual({ via: "map_listing", placeId: "TESTPLACE-1", requested: true });
    expect(JSON.stringify(answer)).not.toContain("made-up number");
  });

  it("a listing without a number, or with spaces only, is 'no number'", async () => {
    vi.stubEnv("GOOGLE_PLACES_API_KEY", "made-up-key");
    fake.db = firms("TESTPLACE-1");
    listingAnswers({ id: "TESTPLACE-1" });
    expect((await livePhoneLookup("f1")).via).toBe("none");
    listingAnswers({ id: "TESTPLACE-1", nationalPhoneNumber: "   " });
    expect((await livePhoneLookup("f1")).via).toBe("none");
  });

  it("when the listing cannot be asked the answer is 'not checked', and the request still counts as made", async () => {
    vi.stubEnv("GOOGLE_PLACES_API_KEY", "made-up-key");
    listingAnswers({ error: "made-up refusal" }, 403);
    fake.db = firms("TESTPLACE-1");
    expect(await livePhoneLookup("f1")).toEqual({
      via: "not_checked",
      placeId: "TESTPLACE-1",
      requested: true,
    });
  });

  it("when the database cannot be read the answer is 'not checked' and no request was made", async () => {
    fake.db = {
      from: () => {
        throw new Error("made-up failure");
      },
    };
    expect(await livePhoneLookup("f1")).toEqual({
      via: "not_checked",
      placeId: null,
      requested: false,
    });
  });
});
