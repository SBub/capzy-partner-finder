/**
 * Second audit round, part 3: every real list in the database (whatever places they are for),
 * checked read-only against the rules a list must keep. No place, firm or postcode is named here:
 * the lists are found by asking the database, and a problem is reported by the firm's database id.
 * Nothing is written by the checks of the real lists; the one test that makes rows rolls them back.
 */
import { describe, expect, test } from "vitest";
import { HAS_PSQL, inRolledBackSession, tagged } from "./helpers";

const LISTS = `
  lists as (
    select g.id, g.rules_version, row_number() over (order by g.created_at) as n
      from firm_group g
     where not g.is_demo and g.city_key !~ '^(zz-test-place-|zzaudit-)'
  ),
  members as (
    select l.n, l.id as group_id, m.firm_id, m.position, m.slot
      from lists l join group_member m on m.group_id = l.id
  ),
  live as (
    select x.* from fact x
     where x.superseded_at is null and x.removed_at is null and x.firm_id in (select firm_id from members)
  )`;

/** One line per list and check: "<list number> <how many members break the rule> <their ids>". */
function check(tag: string, select: string): { list: number; bad: number; ids: string }[] {
  const out = inRolledBackSession(
    `with ${LISTS}, bad as (${select})
     select '${tag} ' || l.n || ' ' || count(b.firm_id) || ' ' || coalesce(string_agg(distinct b.firm_id::text, ','), '-')
       from lists l left join bad b on b.n = l.n group by l.n order by l.n;`,
    "postgres",
  );
  expect(out).not.toMatch(/ERROR:/);
  return tagged(out, tag).map((line) => {
    const [list, bad, ids] = line.split(" ");
    return { list: Number(list), bad: Number(bad), ids };
  });
}
const clean = (rows: { list: number; bad: number; ids: string }[]) => {
  expect(rows.length).toBeGreaterThanOrEqual(2);
  expect(rows.filter((r) => r.bad > 0)).toEqual([]);
};

/**
 * How many real lists this database holds. A database built fresh from the migrations (as in CI) has
 * none, and then there is nothing to inspect: the checks of real lists are skipped, by name, instead
 * of failing or passing on nothing. With one list or more they all run, and still ask for two.
 */
const REAL_LISTS: number = HAS_PSQL
  ? Number(
      tagged(
        inRolledBackSession(
          `with ${LISTS} select 'REAL_LISTS ' || count(*) from lists;`,
          "postgres",
        ),
        "REAL_LISTS",
      )[0],
    )
  : 0;
const NO_REAL_LISTS = REAL_LISTS === 0;

describe.skipIf(!HAS_PSQL)("every real list keeps the rules of a list", () => {
  describe.skipIf(NO_REAL_LISTS)(
    NO_REAL_LISTS
      ? "the real lists (skipped: this database holds no real list, as a fresh one in CI)"
      : "the real lists",
    () => {
      test("there are at least two real lists, for different places, each with 20 members in places 1 to 20 and a recorded rules version", () => {
        const out = inRolledBackSession(
          `with ${LISTS}
       select 'LIST ' || l.n || ' ' || (select count(*) from members m where m.n = l.n)
              || ' ' || (select coalesce(string_agg(m.position::text, ',' order by m.position), '') from members m where m.n = l.n)
              || ' ' || (select count(*) from list_rules_version v where v.version = l.rules_version)
         from lists l order by l.n;
       select 'PLACES ' || count(distinct city_key) from firm_group where not is_demo and city_key !~ '^(zz-test-place-|zzaudit-)';`,
          "postgres",
        );
        const lists = tagged(out, "LIST");
        expect(lists.length).toBeGreaterThanOrEqual(2);
        const places = Array.from({ length: 20 }, (_, i) => i + 1).join(",");
        for (const line of lists) expect(line.split(" ").slice(1)).toEqual(["20", places, "1"]);
        expect(Number(tagged(out, "PLACES")[0])).toBe(lists.length);
      });

      test("every member can be phoned by the stated rule: a phone number quoted from the practice's website, or a map listing that was asked and has one", () => {
        clean(
          check(
            "PHONE",
            `select m.n, m.firm_id from members m
           cross join lateral (select array(select practice_firms(m.firm_id)) as firms) practice
          where not exists (select 1 from fact x where x.firm_id = any(practice.firms) and x.key = 'web.phone'
                               and x.status = 'found' and x.superseded_at is null and x.removed_at is null)
            and not exists (select 1 from live x where x.firm_id = m.firm_id and x.key = 'derived.callable' and x.value ->> 'via' = 'map_listing')`,
          ),
        );
      });

      test("no two members of one list, and no two members of different lists, are the same practice; no firm is in two lists", () => {
        clean(
          check(
            "PRACTICE",
            `select m.n, m.firm_id from members m join members o on o.firm_id <> m.firm_id
          where o.firm_id in (select practice_firms(m.firm_id))
         union all
         select m.n, m.firm_id from members m join members o on o.firm_id = m.firm_id and o.group_id <> m.group_id`,
          ),
        );
      });

      /**
       * A simulated call may end with "do not contact". Nobody was spoken to, so that status is only a
       * label, which a reset removes; it is not counted here. A real one, and the permanent record, are.
       */
      test("no member is flagged as a lender or broker, and none is 'do not contact' (by status or by the permanent record)", () => {
        clean(
          check(
            "FLAG",
            `select m.n, m.firm_id from members m
          where exists (select 1 from live x where x.firm_id = m.firm_id and x.key = 'web.is_lender_or_broker' and x.status = 'found' and x.value = 'true'::jsonb)
             or exists (select 1 from firm_status s where s.firm_id = m.firm_id and s.status = 'do_not_contact' and not s.status_is_simulated)
             or exists (select 1 from firm f where f.id = m.firm_id and is_do_not_contact(f.company_number, f.google_place_id, f.website_domain))`,
          ),
        );
      });

      test("every fact of a member has a source; a registry or website fact also has the address it was read from", () => {
        clean(
          check(
            "SOURCE",
            `select m.n, m.firm_id from members m join live x on x.firm_id = m.firm_id
          where coalesce(btrim(x.source), '') = ''
             or (x.source in ('companies_house', 'website', 'google_places') and x.status = 'found' and coalesce(btrim(x.source_url), '') = '')`,
          ),
        );
      });

      test("every website fact of a member has a quote, and the quote is on a saved page of that same firm (also each entry of a list-valued fact)", () => {
        clean(
          check(
            "QUOTE",
            `select m.n, m.firm_id from members m join live x on x.firm_id = m.firm_id
          where x.source = 'website' and x.status = 'found'
            and (x.quote is null or x.page_snapshot_id is null
                 or not exists (select 1 from page_snapshot p where p.id = x.page_snapshot_id and p.firm_id = x.firm_id
                                   and position(squash_whitespace(x.quote) in squash_whitespace(p.content_text)) > 0))
         union all
         select m.n, m.firm_id from members m join live x on x.firm_id = m.firm_id
           cross join lateral jsonb_array_elements(case when jsonb_typeof(x.value) = 'array' then x.value else '[]'::jsonb end) e
          where x.source = 'website' and x.status = 'found' and jsonb_typeof(e) = 'object'
            and not exists (select 1 from page_snapshot p where p.id::text = e ->> 'page_snapshot_id' and p.firm_id = x.firm_id
                               and position(squash_whitespace(e ->> 'quote') in squash_whitespace(p.content_text)) > 0)`,
          ),
        );
      });

      /**
       * WAS BROKEN in the data of the second list: one member (place 14) carries the size label "larger
       * firm" and its place was saved as a "small team" place.
       * The product decision: a larger firm is NOT left out. It competes with the small teams for the
       * team places, in the same order. What was wrong is the label of the place.
       * NOW (list rules version 4, src/lib/pick/rules.ts and create_group): such a place is saved as
       * "larger_firm", and create_group refuses a place whose label does not say what the firm is.
       * A list made under an earlier rules version keeps its rows as they were saved (a list is a
       * record); its screens show the firm's own size label, "Larger firm", not the saved slot.
       */
      test("from rules version 4 on, a firm the tool labels as larger than a small team has a place saved as 'larger firm', and nobody else has", () => {
        clean(
          check(
            "SIZE",
            `select m.n, m.firm_id from members m join lists l on l.n = m.n join firm f on f.id = m.firm_id
           join group_member gm on gm.group_id = m.group_id and gm.firm_id = m.firm_id
          where l.rules_version >= 4 and (f.size_label = 'larger_firm') <> (gm.slot = 'larger_firm')`,
          ),
        );
      });

      /**
       * WAS WEAK in the data of both lists. A website fact that carries a number (how many
       * accountants) was "proved" by a quote that does not contain that number, in figures or in
       * words: for example a heading of a team page. The quote is on the page, so the database check
       * passed, but a reader could not see the number in it.
       * NOW (src/lib/extract/verify.ts): a count that is not stated in its quote is saved as an
       * estimate, and shown as one. Only a count that is not an estimate must show its number.
       */
      test("a website fact that is a number, and not an estimate, has that number in its quote", () => {
        clean(
          check(
            "NUMBER",
            `select m.n, m.firm_id from members m join live x on x.firm_id = m.firm_id
          where x.source = 'website' and x.status = 'found' and x.key = 'web.accountant_count' and not x.is_estimate
            and jsonb_typeof(x.value) = 'number' and (x.value #>> '{}')::numeric > 1
            and x.quote !~ ('(^|[^0-9])' || (x.value #>> '{}') || '([^0-9]|$)')
            and x.quote !~* '(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)'`,
          ),
        );
      });
    },
  );

  test("the database refuses a new list that saves a larger firm as a small team, or a small team as a larger firm", () => {
    const out = inRolledBackSession(
      `insert into firm (id, name, company_number, size_label) values
         ('00000000-0000-4000-8000-0000000512e1', 'Audit Test Larger', 'ZZAUDITSIZE1', 'larger_firm'),
         ('00000000-0000-4000-8000-0000000512e2', 'Audit Test Team', 'ZZAUDITSIZE2', 'small_team');
       \\echo STEP larger-as-team
       select create_group('zzaudit-size', 1, (select max(version) from list_rules_version), 'ZZAUDIT', null,
         '[{"firm_id": "00000000-0000-4000-8000-0000000512e1", "position": 1, "slot": "small_team", "reason": "made-up"}]'::jsonb);
       \\echo STEP team-as-larger
       select create_group('zzaudit-size', 1, (select max(version) from list_rules_version), 'ZZAUDIT', null,
         '[{"firm_id": "00000000-0000-4000-8000-0000000512e2", "position": 1, "slot": "larger_firm", "reason": "made-up"}]'::jsonb);
       \\echo STEP honest
       select 'MADE ' || (create_group('zzaudit-size', 1, (select max(version) from list_rules_version), 'ZZAUDIT', null,
         '[{"firm_id": "00000000-0000-4000-8000-0000000512e1", "position": 1, "slot": "larger_firm", "reason": "made-up"},
           {"firm_id": "00000000-0000-4000-8000-0000000512e2", "position": 2, "slot": "small_team", "reason": "made-up"}]'::jsonb) is not null);
       \\echo STEP end`,
    );
    const step = (name: string) =>
      out.slice(
        out.indexOf(`STEP ${name}\n`),
        out.indexOf("STEP ", out.indexOf(`STEP ${name}\n`) + 5),
      );
    expect(step("larger-as-team")).toContain("member_not_allowed");
    expect(step("team-as-larger")).toContain("member_not_allowed");
    expect(tagged(out, "MADE")).toEqual(["true"]);
  });
});
