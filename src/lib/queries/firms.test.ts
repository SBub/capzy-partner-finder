import { describe, expect, it, vi } from "vitest";
import { fakeDb } from "../pick/fake-db";
import { describeStatus, getCities, getFirmList, getFirmPage, websiteFromPages } from "./firms";

const fake = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  db: () => fake.db,
}));

const NOW = Date.parse("2000-01-01T12:00:00Z");
const later = "2000-01-01T12:30:00Z";
const earlier = "2000-01-01T11:30:00Z";

function status(o: Partial<Parameters<typeof describeStatus>[0] & object> = {}) {
  return {
    firm_id: "f1",
    status: "new",
    reserved_by: null,
    reserved_until: null,
    callback_at: null,
    callback_owner: null,
    notes_missing: false,
    updated_at: "2000-01-01T09:00:00Z",
    ...o,
  };
}

describe("the status shown for a firm", () => {
  it("a firm nobody touched is new", () => {
    expect(describeStatus(undefined, undefined, NOW)).toEqual({
      statusKey: "new",
      statusText: "New",
      notesMissing: false,
    });
    expect(describeStatus(status(), undefined, NOW).statusKey).toBe("new");
  });

  it("do not contact wins over everything else on the row", () => {
    const row = status({
      status: "do_not_contact",
      reserved_by: "Robin #0a0a0a",
      reserved_until: later,
      notes_missing: true,
    });
    expect(describeStatus(row, { actor: "Robin #0a0a0a" }, NOW)).toEqual({
      statusKey: "do_not_contact",
      statusText: "Do not contact",
      notesMissing: false,
    });
  });

  it("reserved while the reservation runs, with the name shown without the person id", () => {
    const row = status({ reserved_by: "Robin #0a0a0a", reserved_until: later });
    expect(describeStatus(row, { actor: "Robin #0a0a0a" }, NOW)).toEqual({
      statusKey: "reserved",
      statusText: "Reserved by Robin",
      notesMissing: false,
    });
  });

  it("a reservation that ran out no longer reserves the firm", () => {
    const row = status({
      status: "no_answer",
      reserved_by: "Robin #0a0a0a",
      reserved_until: earlier,
    });
    expect(describeStatus(row, undefined, NOW).statusKey).toBe("no_answer");
    // At the very moment it ends it is over.
    expect(
      describeStatus(
        status({ reserved_by: "Robin #0a0a0a", reserved_until: "2000-01-01T12:00:00Z" }),
        undefined,
        NOW,
      ).statusKey,
    ).toBe("new");
  });

  it("a call left open after its reservation ran out is 'notes missing', and says whose call it was", () => {
    const row = status({ reserved_by: "Robin #0a0a0a", reserved_until: earlier });
    expect(describeStatus(row, { actor: "Robin #0a0a0a" }, NOW)).toEqual({
      statusKey: "notes_missing",
      statusText: "Notes missing (call by Robin)",
      notesMissing: true,
    });
  });

  it("the database's own 'notes missing' flag shows even while the firm is reserved", () => {
    const row = status({
      notes_missing: true,
      reserved_by: "Robin #0a0a0a",
      reserved_until: later,
    });
    expect(describeStatus(row, undefined, NOW)).toEqual({
      statusKey: "notes_missing",
      statusText: "Notes missing",
      notesMissing: true,
    });
  });

  it("call back shows the day and who took it", () => {
    const row = status({
      status: "call_back",
      callback_at: "2000-02-03T09:00:00Z",
      callback_owner: "Sam #1b1b1b",
    });
    expect(describeStatus(row, undefined, NOW).statusText).toBe("Call back 3 Feb 2000, Sam");
    expect(
      describeStatus(
        status({ status: "call_back", callback_at: "2000-02-03T09:00:00Z" }),
        undefined,
        NOW,
      ).statusText,
    ).toBe("Call back 3 Feb 2000");
    expect(describeStatus(status({ status: "call_back" }), undefined, NOW).statusText).toBe(
      "Call back date unknown",
    );
  });

  it("the other results read as their label; a status this code does not know reads as new", () => {
    expect(describeStatus(status({ status: "joined" }), undefined, NOW)).toEqual({
      statusKey: "joined",
      statusText: "Joined",
      notesMissing: false,
    });
    expect(describeStatus(status({ status: "not_interested" }), undefined, NOW).statusText).toBe(
      "Not interested",
    );
    expect(describeStatus(status({ status: "made_up_status" }), undefined, NOW).statusKey).toBe(
      "new",
    );
  });
});

describe("the website row of the firm page", () => {
  it("no saved page: no website row", () => {
    expect(websiteFromPages([])).toBeNull();
  });

  it("the site is where most pages are, each page counted once, and the date is the latest reading", () => {
    const pages = [
      { url: "https://www.made-up-firm.example/", fetched_at: "2000-03-02T10:00:00Z" },
      { url: "https://www.made-up-firm.example/contact", fetched_at: "2000-03-02T10:00:00Z" },
      { url: "https://other.example/", fetched_at: "2000-03-01T10:00:00Z" },
      // The same pages from an earlier reading.
      { url: "https://www.made-up-firm.example/", fetched_at: "2000-01-01T10:00:00Z" },
      { url: "https://other.example/", fetched_at: "2000-01-01T10:00:00Z" },
    ];
    expect(websiteFromPages(pages)).toEqual({
      origin: "https://www.made-up-firm.example",
      readAt: "2000-03-02T10:00:00Z",
      pages: 3,
    });
  });

  it("something that is not a web address is never shown as a website", () => {
    const pages = [
      { url: "javascript:alert(1)", fetched_at: "2000-03-02T10:00:00Z" },
      { url: "not an address", fetched_at: "2000-03-02T10:00:00Z" },
      { url: "ftp://files.example/a", fetched_at: "2000-03-02T10:00:00Z" },
    ];
    expect(websiteFromPages(pages)).toBeNull();
    expect(
      websiteFromPages([
        ...pages,
        { url: "http://made-up-firm.example/", fetched_at: "2000-03-01T10:00:00Z" },
      ]),
    ).toEqual({
      origin: "http://made-up-firm.example",
      readAt: "2000-03-01T10:00:00Z",
      pages: 1,
    });
  });
});

describe("the cities that were searched", () => {
  it("each city once, the one searched last first, under the name typed last", async () => {
    fake.db = fakeDb({
      search_run: [
        { city_key: "made upton", city_label: "made upton", started_at: "2000-01-01T00:00:00Z" },
        { city_key: "sampleford", city_label: "Sampleford", started_at: "2000-01-02T00:00:00Z" },
        { city_key: "made upton", city_label: "Made Upton", started_at: "2000-01-03T00:00:00Z" },
      ],
    });
    expect(await getCities()).toEqual([
      { cityKey: "made upton", cityLabel: "Made Upton" },
      { cityKey: "sampleford", cityLabel: "Sampleford" },
    ]);
  });
});

const current = { superseded_at: null, removed_at: null };

describe("the list of a city", () => {
  const tables = () => ({
    firm_group: [
      { id: "g1", city_key: "made upton", seq: 1, rules_version: 2, note: null, is_demo: false },
      {
        id: "g2",
        city_key: "made upton",
        seq: 2,
        rules_version: 3,
        note: "Only 3 firms passed.",
        is_demo: false,
      },
      { id: "demo", city_key: "made upton", seq: 9, rules_version: 3, note: null, is_demo: true },
    ],
    group_member: [
      { group_id: "g2", firm_id: "b", position: 2, slot: "solo", reason: "reason b" },
      { group_id: "g2", firm_id: "a", position: 1, slot: "solo", reason: "reason a" },
      { group_id: "g2", firm_id: "c", position: 3, slot: "small_team", reason: "reason c" },
      { group_id: "g2", firm_id: "deleted", position: 4, slot: "solo", reason: "reason d" },
      { group_id: "g1", firm_id: "old", position: 1, slot: "solo", reason: "earlier list" },
    ],
    firm: [
      { id: "a", name: "Made-Up Firm A", size_label: "solo", call_label: "not_checked" },
      { id: "b", name: "Made-Up Firm B", size_label: "small_team", call_label: "ok_to_call" },
      { id: "c", name: "Made-Up Firm C", size_label: "not_confirmed", call_label: "not_checked" },
    ],
    firm_status: [
      {
        firm_id: "a",
        status: "new",
        reserved_by: null,
        reserved_until: null,
        callback_at: null,
        callback_owner: null,
        notes_missing: false,
        updated_at: "2000-01-01T00:00:00Z",
      },
      {
        firm_id: "b",
        status: "joined",
        reserved_by: null,
        reserved_until: null,
        callback_at: null,
        callback_owner: null,
        notes_missing: false,
        updated_at: "2000-01-05T00:00:00Z",
        status_is_simulated: true,
      },
    ],
    fact: [
      {
        firm_id: "a",
        key: "estimate.clients_in_sectors",
        status: "found",
        value: { total: 42 },
        ...current,
      },
      {
        firm_id: "b",
        key: "estimate.clients_in_sectors",
        status: "not_found",
        value: { total: 3 },
        ...current,
      },
      {
        firm_id: "c",
        key: "estimate.clients_in_sectors",
        status: "found",
        value: { total: 7 },
        superseded_at: "2000-01-01T00:00:00Z",
        removed_at: null,
      },
      { firm_id: "a", key: "web.finance_offer", status: "found", value: true, ...current },
      { firm_id: "b", key: "web.finance_offer", status: "found", value: false, ...current },
    ],
    sales_call: [
      { firm_id: "c", actor: "Robin #0a0a0a", ended_at: null },
      { firm_id: "a", actor: "Robin #0a0a0a", ended_at: "2000-01-01T00:00:00Z" },
    ],
    firm_link: [
      { firm_a: "a", firm_b: "zz", state: "possible" },
      { firm_a: "0", firm_b: "c", state: "possible" },
      { firm_a: "b", firm_b: "zz", state: "different" },
    ],
  });

  it("a city without a list is null", async () => {
    fake.db = fakeDb(tables());
    expect(await getFirmList("sampleford")).toBeNull();
  });

  it("is the latest real list, never the example one, in list order", async () => {
    fake.db = fakeDb(tables());
    const list = await getFirmList("made upton");
    expect(list).toMatchObject({
      groupId: "g2",
      seq: 2,
      rulesVersion: 3,
      note: "Only 3 firms passed.",
      isDemo: false,
    });
    expect(list?.rows.map((r) => [r.position, r.firmId, r.name, r.reason])).toEqual([
      [1, "a", "Made-Up Firm A", "reason a"],
      [2, "b", "Made-Up Firm B", "reason b"],
      [3, "c", "Made-Up Firm C", "reason c"],
    ]);
  });

  it("each row shows its own estimate, status, duplicate flag and tag", async () => {
    fake.db = fakeDb(tables());
    const [a, b, c] = (await getFirmList("made upton"))!.rows;
    // The estimate: a number only when one was found and is still current.
    expect([a.clientsInSectors, b.clientsInSectors, c.clientsInSectors]).toEqual([42, null, null]);
    // A possible duplicate counts from either side of the pair; a pair a person called different does not.
    expect([a.possibleDuplicate, b.possibleDuplicate, c.possibleDuplicate]).toEqual([
      true,
      false,
      true,
    ]);
    expect([a.tags, b.tags, c.tags]).toEqual([["Says it helps clients raise finance"], [], []]);
    expect([a.statusShort, b.statusShort, c.statusShort]).toEqual(["New", "Joined", "New"]);
    // An untouched firm has no "last change"; a simulated result is marked.
    expect([a.statusChangedAt, b.statusChangedAt, c.statusChangedAt]).toEqual([
      null,
      "2000-01-05T00:00:00Z",
      null,
    ]);
    expect([a.statusSimulated, b.statusSimulated, c.statusSimulated]).toEqual([false, true, false]);
  });
});

describe("the firm page", () => {
  const status = {
    firm_id: "a",
    status: "call_back",
    reserved_by: null,
    reserved_until: null,
    callback_at: "2000-02-03T09:00:00Z",
    callback_owner: "Sam #1b1b1b",
    notes_missing: false,
  };
  const tables = (o: Record<string, Record<string, unknown>[]> = {}) => ({
    firm: [
      {
        id: "a",
        name: "MADE UP A LIMITED",
        company_number: "TEST0001",
        size_label: "solo",
        call_label: "not_checked",
        legal_form: "ltd",
        google_place_id: null,
      },
      {
        id: "listing",
        name: "Google Maps listing",
        company_number: null,
        size_label: "not_confirmed",
        call_label: "not_checked",
        legal_form: null,
        google_place_id: "TESTPLACE-1",
      },
      { id: "twin", name: "Made-Up Twin" },
      { id: "sister", name: "MADE UP SISTER LIMITED" },
    ],
    firm_status: [status],
    firm_office: [
      {
        firm_id: "a",
        postcode: "ZZ1 1ZZ",
        area: "Made Upton",
        address_key: "ZZ1 1ZZ|12",
        source: "companies_house",
      },
      {
        firm_id: "sister",
        postcode: "ZZ1 1ZZ",
        area: null,
        address_key: "ZZ1 1ZZ|12",
        source: "companies_house",
      },
      {
        firm_id: "listing",
        postcode: "ZZ7 7ZZ",
        area: "Made Upton",
        address_key: "area:made upton",
        source: "google_places",
      },
    ],
    fact: [
      {
        firm_id: "a",
        key: "ch.officers",
        status: "found",
        value: [{ name: "PLACEHOLDER, Ada", role: "director" }],
        ...current,
      },
      {
        firm_id: "sister",
        key: "ch.officers",
        status: "found",
        value: [{ name: "PLACEHOLDER, Ada", role: "director" }],
        ...current,
      },
      {
        firm_id: "a",
        key: "web.url",
        status: "found",
        value: "https://old.example/",
        superseded_at: "2000-01-01T00:00:00Z",
        removed_at: null,
      },
    ],
    firm_link: [
      { firm_a: "a", firm_b: "twin", state: "possible", matched_on: ["name_postcode"] },
      { firm_a: "0gone", firm_b: "a", state: "possible", matched_on: ["domain"] },
    ],
    group_member: [] as Record<string, unknown>[],
    sales_call: [
      {
        id: "c1",
        firm_id: "a",
        actor: "Robin #0a0a0a",
        started_at: "2000-01-01T10:00:00Z",
        ended_at: "2000-01-01T10:05:00Z",
        is_simulated: true,
      },
    ],
    status_change: [
      {
        firm_id: "a",
        at: "2000-01-01T10:00:00Z",
        event: "call_started",
        to_status: "new",
        actor: "Robin #0a0a0a",
        call_id: "c1",
      },
      {
        firm_id: "a",
        at: "2000-01-01T10:05:00Z",
        event: "result_saved",
        to_status: "call_back",
        actor: "Robin #0a0a0a",
        call_id: "c1",
      },
      {
        firm_id: "a",
        at: "2000-01-02T09:00:00Z",
        event: "reopened",
        to_status: "new",
        actor: "Sam #1b1b1b",
        call_id: null,
      },
    ],
    page_snapshot: [
      { firm_id: "a", url: "https://made-up-a.example/", fetched_at: "2000-01-01T08:00:00Z" },
    ],
    ...o,
  });
  const inList = (firm_id: string, o: Record<string, unknown> = {}) => ({
    firm_id,
    position: 4,
    reason: "the reason",
    firm: { name: "MADE UP SISTER LIMITED" },
    firm_group: { city_key: "made upton", is_demo: false, created_at: "2000-01-01T00:00:00Z" },
    ...o,
  });

  it("an unknown firm is null", async () => {
    fake.db = fakeDb(tables());
    expect(await getFirmPage("nobody")).toBeNull();
  });

  it("a registered company shows its postcode; a firm that is not a company may work from a home, so only its area is shown", async () => {
    fake.db = fakeDb(tables());
    expect((await getFirmPage("a"))?.places).toEqual(["ZZ1 1ZZ"]);
    expect((await getFirmPage("listing"))?.places).toEqual(["Made Upton"]);
  });

  it("the header says when to call back and who took it", async () => {
    fake.db = fakeDb(tables());
    expect((await getFirmPage("a"))?.status).toMatchObject({
      statusKey: "call_back",
      raw: "call_back",
      simulated: false,
      detail: "Call back on 3 Feb 2000, Sam",
    });
  });

  it("a reserved firm says by whom and until what time, in UK time", async () => {
    const until = new Date(Date.now() + 30 * 60_000);
    fake.db = fakeDb(
      tables({
        firm_status: [
          {
            ...status,
            status: "new",
            reserved_by: "Robin #0a0a0a",
            reserved_until: until.toISOString(),
          },
        ],
      }),
    );
    const time = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Europe/London",
    }).format(until);
    expect((await getFirmPage("a"))?.status.detail).toBe(`Reserved by Robin until ${time}`);
  });

  it("history: newest first, names without the person id, the result named, simulated calls marked", async () => {
    fake.db = fakeDb(tables());
    expect((await getFirmPage("a"))?.history).toEqual([
      { at: "2000-01-02T09:00:00Z", text: "Reopened, by Sam", simulated: false, callId: null },
      {
        at: "2000-01-01T10:05:00Z",
        text: "Result saved: Call back, by Robin",
        simulated: true,
        callId: "c1",
      },
      { at: "2000-01-01T10:00:00Z", text: "Call started, by Robin", simulated: true, callId: "c1" },
    ]);
  });

  it("possible duplicates from either side of the pair, with a name even when the other record is gone", async () => {
    fake.db = fakeDb(tables());
    expect((await getFirmPage("a"))?.possibleDuplicates).toEqual([
      { firmId: "twin", name: "Made-Up Twin", matchedOn: ["name_postcode"] },
      { firmId: "0gone", name: "another record", matchedOn: ["domain"] },
    ]);
  });

  it("only current facts are shown, and an open call is the one without an end", async () => {
    fake.db = fakeDb(
      tables({
        sales_call: [
          {
            id: "c2",
            firm_id: "a",
            actor: "Robin #0a0a0a",
            started_at: "2000-01-03T10:00:00Z",
            ended_at: null,
          },
        ],
      }),
    );
    const page = await getFirmPage("a");
    expect(page?.facts.map((f) => f.key)).toEqual(["ch.officers"]);
    expect(page?.openCall).toEqual({
      id: "c2",
      actor: "Robin #0a0a0a",
      startedAt: "2000-01-03T10:00:00Z",
    });
    fake.db = fakeDb(tables());
    expect((await getFirmPage("a"))?.openCall).toBeNull();
  });

  it("its place in a list: a real list before the example list, then the newest", async () => {
    fake.db = fakeDb(
      tables({
        group_member: [
          inList("a", {
            position: 9,
            firm_group: {
              city_key: "made upton",
              is_demo: true,
              created_at: "2000-03-01T00:00:00Z",
            },
          }),
          inList("a", {
            position: 5,
            firm_group: {
              city_key: "made upton",
              is_demo: false,
              created_at: "2000-01-01T00:00:00Z",
            },
          }),
          inList("a", {
            position: 2,
            firm_group: [
              { city_key: "sampleford", is_demo: false, created_at: "2000-02-01T00:00:00Z" },
            ],
          }),
        ],
      }),
    );
    const page = await getFirmPage("a");
    expect(page?.listPlace).toEqual({
      position: 2,
      reason: "the reason",
      cityKey: "sampleford",
      isDemo: false,
    });
    expect(page?.samePracticeAs).toBeNull();
  });

  it("a company outside every list points at the sister company that is in one", async () => {
    fake.db = fakeDb(tables({ group_member: [inList("sister")] }));
    const page = await getFirmPage("a");
    expect(page?.listPlace).toBeNull();
    expect(page?.samePracticeAs).toEqual({ firmId: "sister", name: "MADE UP SISTER LIMITED" });
  });

  it("the website row comes from the pages we saved", async () => {
    fake.db = fakeDb(tables());
    expect((await getFirmPage("a"))?.website).toEqual({
      origin: "https://made-up-a.example",
      readAt: "2000-01-01T08:00:00Z",
      pages: 1,
    });
    expect((await getFirmPage("listing"))?.website).toBeNull();
  });
});
