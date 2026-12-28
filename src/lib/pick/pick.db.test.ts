import { afterAll, describe, expect, it } from "vitest";
import { db, must } from "../db";
import { currentGroup, numberNeeded, pickGroup, pickGroupWith, type PhoneLookup } from "./index";
import { testWorld } from "./test-db";
import { SEARCH_SETTINGS } from "../search/settings";
import { ownerUpdate } from "../../../tests/setup/owner";

const world = testWorld();
afterAll(async () => {
  await world.cleanup();
  must(await db().from("existing_partner").delete().like("company_number", "TEST%"));
});

describe("pickGroup against the database", () => {
  it("says so when the city has no firms", async () => {
    await expect(pickGroup(`${world.cityKey}-empty`, 1, "tester")).rejects.toThrow(
      /Run a search first/,
    );
    expect(await currentGroup(`${world.cityKey}-empty`)).toBeNull();
  }, 30000);

  it("creates one group, pressed twice or at the same moment", async () => {
    const big = await world.goodFirm({
      size: "small_team",
      estimate: 30,
      clients: 80,
      sectors: ["construction"],
    });
    const mid = await world.goodFirm({ size: "solo", estimate: 12 });
    const none = await world.goodFirm({ size: "solo", sectors: ["construction", "retail"] });
    // Nothing at all is known about this one: it stays out.
    const notConfirmed = await world.firm({ size: "not_confirmed" });
    // Known only from Companies House as an active accounting firm: it may fill an empty place.
    const anchored = await world.firm({ size: "not_confirmed" });
    await world.fact(anchored, "ch.status", { status: "active", type: "ltd" });
    await world.fact(anchored, "ch.sic_codes", [SEARCH_SETTINGS.accountingSic[0]]);
    const partner = await world.goodFirm({ size: "solo", estimate: 400 });
    const partnerNumber = (
      must(await db().from("firm").select("company_number").eq("id", partner).single()) as {
        company_number: string;
      }
    ).company_number;
    must(
      await db()
        .from("existing_partner")
        .insert({ company_number: partnerNumber, added_by: "tester" }),
    );
    const contacted = await world.goodFirm({ size: "solo", estimate: 300 });
    ownerUpdate("firm_status", { status: "no_answer" }, { firm_id: contacted });

    // No phone number, no place: the best estimate of all does not help.
    const noPhone = await world.goodFirm({
      size: "solo",
      estimate: 999,
      phone: false,
      name: "Zz Made-Up No Number",
    });
    const unchecked = await world.goodFirm({ size: "solo", estimate: 998, phone: false });
    // A stand-in for the live map listing: one firm has a number there, one has none, one cannot be asked.
    const lookedUp: string[] = [];
    const phoneLookup: PhoneLookup = async (id) => {
      lookedUp.push(id);
      if (id === anchored) return { via: "map_listing", placeId: "TESTPLACE1", requested: true };
      if (id === unchecked) return { via: "not_checked", placeId: "TESTPLACE2", requested: true };
      return { via: "none", placeId: null, requested: false };
    };
    const [a, b] = await Promise.all([
      pickGroupWith(world.cityKey, 1, "tester", { phoneLookup }),
      pickGroupWith(world.cityKey, 1, "tester", { phoneLookup }),
    ]);
    expect(a.groupId).toBe(b.groupId);
    expect([a.created, b.created].filter(Boolean)).toHaveLength(1);
    const again = await pickGroup(world.cityKey, 1, "someone else");
    expect(again).toEqual({ groupId: a.groupId, created: false });

    const group = (await currentGroup(world.cityKey))!;
    expect(group.groupId).toBe(a.groupId);
    expect(group.seq).toBe(1);
    expect(group.rulesVersion).toBeGreaterThanOrEqual(1);
    expect(group.members.map((m) => m.firmId)).toEqual([big, mid, none, anchored]);
    expect(group.members.map((m) => m.position)).toEqual([1, 2, 3, 4]);
    expect(group.members.map((m) => m.slot)).toEqual([
      "small_team",
      "solo",
      "solo",
      "not_confirmed",
    ]);
    expect(group.members[3].reason).toBe(
      "No client estimate for this firm; it is registered on Companies House as an accounting firm, and no website of this firm has been read, so sectors and team size are to ask on the call.",
    );
    expect(group.note).toMatch(/1 firm has a size we could not confirm; ask on the call\./);
    expect(group.note).toMatch(
      /1 firm was left out because the map listing could not be asked for a phone number; pick again later\.$/,
    );
    for (const left of [noPhone, unchecked])
      expect(group.members.some((m) => m.firmId === left)).toBe(false);
    // Firms with a number on their own website are never looked up.
    for (const id of [big, mid, none]) expect(lookedUp).not.toContain(id);

    // Our decision is saved, never a number; "could not be checked" is not a decision.
    const decisions = must(
      await db()
        .from("fact")
        .select("firm_id, status, value, source, source_url")
        .eq("key", "derived.callable")
        .in("firm_id", [anchored, noPhone, unchecked])
        .is("superseded_at", null),
    ) as {
      firm_id: string;
      status: string;
      value: unknown;
      source: string;
      source_url: string | null;
    }[];
    expect(decisions.find((d) => d.firm_id === anchored)).toMatchObject({
      status: "found",
      value: { via: "map_listing" },
      source: "derived",
      source_url: "https://www.google.com/maps/place/?q=place_id:TESTPLACE1",
    });
    expect(decisions.find((d) => d.firm_id === noPhone)).toMatchObject({
      status: "not_found",
      value: { via: "none" },
      source_url: null,
    });
    expect(decisions.find((d) => d.firm_id === unchecked)).toBeUndefined();
    expect(JSON.stringify(decisions.map((d) => [d.value, d.source_url]))).not.toMatch(/\d{5,}/);

    // The firm without a number waits in its own list, and leaves it by itself once a number is found.
    const needed = await numberNeeded(world.cityKey, 5);
    expect(needed.map((n) => n.firmId)).toEqual([noPhone]);
    expect(needed[0]).toMatchObject({
      name: "Zz Made-Up No Number",
      sizeLabel: "solo",
      estimate: { total: 999 },
    });
    expect(needed[0].reason).toMatch(/^About \d+ active companies/);
    expect(await numberNeeded(world.cityKey, 0)).toEqual([]);
    expect(group.members[0].reason).toBe(
      "About 80 active companies are registered at this firm's address (estimate), 30 in Capzy's sectors, and its website names construction.",
    );
    expect(group.note).toMatch(
      /Only 2 solo firms passed the checks\. Only 1 team firm passed the checks\./,
    );
    for (const left of [notConfirmed, partner, contacted])
      expect(group.members.some((m) => m.firmId === left)).toBe(false);
    expect(
      must(await db().from("firm_group").select("id").eq("city_key", world.cityKey)),
    ).toHaveLength(1);
  }, 30000);

  it("the next group contains only firms that were in no group before", async () => {
    const fresh = await world.goodFirm({ size: "small_team", estimate: 4 });
    // A second company of a practice that is already in group 1 must not get a call of its own.
    const first = (await currentGroup(world.cityKey))!.members[0].firmId;
    const sibling = await world.goodFirm({ size: "solo", estimate: 500 });
    const address = `zz made-up row ${world.cityKey}`;
    for (const id of [first, sibling]) {
      must(
        await db().from("firm_office").insert({
          firm_id: id,
          postcode: "ZZ99 9ZZ",
          address_key: address,
          source: "companies_house",
        }),
      );
      await world.fact(id, "ch.officers", [{ name: "PLACEHOLDER, Ada", role: "director" }]);
    }
    // Two new companies of one other practice: only one of them is picked.
    const twinA = await world.goodFirm({ size: "solo", estimate: 9 });
    const twinB = await world.goodFirm({ size: "solo", estimate: 3 });
    for (const id of [twinA, twinB]) {
      must(
        await db()
          .from("firm_office")
          .insert({
            firm_id: id,
            postcode: "ZZ99 9ZZ",
            address_key: `${address} b`,
            source: "companies_house",
          }),
      );
      await world.fact(id, "ch.officers", [{ name: "SAMPLE, Bo", role: "director" }]);
    }
    const second = await pickGroup(world.cityKey, 2, "tester");
    expect(second.created).toBe(true);
    const group = (await currentGroup(world.cityKey))!;
    expect(group.seq).toBe(2);
    expect(group.members.map((m) => m.firmId)).toEqual([twinA, fresh]);
  }, 30000);

  it("refuses a group number that skips ahead, and leaves no half group", async () => {
    await world.goodFirm({ size: "solo", estimate: 2 });
    await expect(pickGroup(world.cityKey, 9, "tester")).rejects.toThrow(/unexpected_seq/);
    expect(
      must(await db().from("firm_group").select("id").eq("city_key", world.cityKey).eq("seq", 9)),
    ).toHaveLength(0);
  }, 30000);

  it("the database refuses a firm that was already contacted even if the code offered it, and nothing is saved", async () => {
    // The same guard also refuses do-not-contact firms. That list can never be deleted from,
    // so this test uses the status instead and leaves nothing behind.
    const id = await world.firm({ size: "solo" });
    ownerUpdate("firm_status", { status: "not_interested" }, { firm_id: id });
    const city = `${world.cityKey}-direct`;
    const { error } = await db().rpc("create_group", {
      p_city_key: city,
      p_seq: 1,
      p_rules_version: 1,
      p_actor: "tester",
      p_note: null,
      p_members: [{ firm_id: id, position: 1, slot: "solo", reason: "made-up" }],
    });
    expect(error?.message).toMatch(/member_not_allowed/);
    expect(must(await db().from("firm_group").select("id").eq("city_key", city))).toHaveLength(0);
  }, 30000);
});
