-- Every fact has a source, and a fact found on a website also has the exact quote and the saved
-- page it was read from. The table refuses a found website fact without them, whoever writes it.
-- A firm has one current answer per question.
--
-- Fixture, all made-up and rolled back at the end:
--   firm ...0a5-...01 (ZZPGTAP501) with one saved page ...0a5-...f1 on a made-up address
begin;
select plan(17);

insert into public.firm (id, name, company_number)
values ('00000000-0000-0000-00a5-000000000001', 'Pgtap Made-up Fact Firm', 'ZZPGTAP501');
insert into public.page_snapshot (id, firm_id, url, content_text, content_hash)
values ('00000000-0000-0000-00a5-0000000000f1', '00000000-0000-0000-00a5-000000000001',
        'https://pgtap.invalid/about', 'We are two made-up accountants.', 'pgtap-hash');

select throws_ok(
  $$insert into public.fact (firm_id, key, status, value, source, source_url, page_snapshot_id,
                             fetched_at)
    values ('00000000-0000-0000-00a5-000000000001', 'web.pgtap_a', 'found', '2'::jsonb, 'website',
            'https://pgtap.invalid/about', '00000000-0000-0000-00a5-0000000000f1', now())$$,
  '23514', null,
  'a found website fact without a quote is refused'
);
select throws_ok(
  $$insert into public.fact (firm_id, key, status, value, source, source_url, quote, fetched_at)
    values ('00000000-0000-0000-00a5-000000000001', 'web.pgtap_a', 'found', '2'::jsonb, 'website',
            'https://pgtap.invalid/about', 'two made-up accountants', now())$$,
  '23514', null,
  'a found website fact without its saved page is refused'
);
select throws_ok(
  $$insert into public.fact (firm_id, key, status, value, source, quote, page_snapshot_id,
                             fetched_at)
    values ('00000000-0000-0000-00a5-000000000001', 'web.pgtap_a', 'found', '2'::jsonb, 'website',
            'two made-up accountants', '00000000-0000-0000-00a5-0000000000f1', now())$$,
  '23514', null,
  'a found fact without the address of its source is refused'
);
select throws_ok(
  $$insert into public.fact (firm_id, key, status, value, source, source_url, quote,
                             page_snapshot_id, fetched_at)
    values ('00000000-0000-0000-00a5-000000000001', 'web.pgtap_a', 'found', '2'::jsonb, 'website',
            'https://pgtap.invalid/about', 'two made-up accountants',
            '00000000-0000-0000-00a5-0000000000ff', now())$$,
  '23503', null,
  'a found website fact that points at a page we never saved is refused'
);
select lives_ok(
  $$insert into public.fact (firm_id, key, status, value, source, source_url, quote,
                             page_snapshot_id, fetched_at)
    values ('00000000-0000-0000-00a5-000000000001', 'web.pgtap_a', 'found', '2'::jsonb, 'website',
            'https://pgtap.invalid/about', 'two made-up accountants',
            '00000000-0000-0000-00a5-0000000000f1', now())$$,
  'a found website fact with its quote and its saved page is saved'
);
select lives_ok(
  $$insert into public.fact (firm_id, key, status, source, fetched_at)
    values ('00000000-0000-0000-00a5-000000000001', 'web.pgtap_b', 'not_found', 'website', now())$$,
  '"not found" on a website is saved without a quote: there is nothing to quote'
);
select throws_ok(
  $$insert into public.fact (firm_id, key, status, value, source, fetched_at)
    values ('00000000-0000-0000-00a5-000000000001', 'ch.pgtap_c', 'found', '1'::jsonb,
            'companies_house', now())$$,
  '23514', null,
  'a found fact from any other source needs the address of its source too'
);
select throws_ok(
  $$insert into public.fact (firm_id, key, status, source, fetched_at)
    values ('00000000-0000-0000-00a5-000000000001', 'web.pgtap_d', 'not_found', 'a guess', now())$$,
  '23514', null,
  'a fact from an unknown kind of source is refused'
);
select throws_ok(
  $$insert into public.fact (firm_id, key, status, source, fetched_at)
    values ('00000000-0000-0000-00a5-000000000001', 'web.pgtap_b', 'not_found', 'website', now())$$,
  '23505', null,
  'a firm cannot have two current answers to the same question'
);

-- The functions that save facts go through the same table rules ----------------------------------
select throws_ok(
  $$select public.save_website_facts('00000000-0000-0000-00a5-000000000001',
      '[{"key": "web.pgtap_e", "status": "found", "value": 3,
         "source_url": "https://pgtap.invalid/about", "fetched_at": "2026-01-01T00:00:00Z"}]'::jsonb,
      'small_team')$$,
  '23514', null,
  'save_website_facts cannot save a found fact without quote and page'
);
select is(
  (select size_label from public.firm where id = '00000000-0000-0000-00a5-000000000001'),
  'not_confirmed',
  'and the size label that came with the refused facts is not saved either'
);

-- The quote itself -------------------------------------------------------------------------------
insert into public.firm (id, name, company_number)
values ('00000000-0000-0000-00a5-000000000002', 'Pgtap Made-up Other Firm', 'ZZPGTAP502');
select throws_like(
  $$insert into public.fact (firm_id, key, status, value, source, source_url, quote,
                             page_snapshot_id, fetched_at)
    values ('00000000-0000-0000-00a5-000000000001', 'web.pgtap_q1', 'found', 'true'::jsonb, 'website',
            'https://pgtap.invalid/about', 'We have 400 offices in every town.',
            '00000000-0000-0000-00a5-0000000000f1', now())$$,
  'quote_not_on_page%',
  'a quote that is not on the saved page is refused'
);
select throws_like(
  $$insert into public.fact (firm_id, key, status, value, source, source_url, quote,
                             page_snapshot_id, fetched_at)
    values ('00000000-0000-0000-00a5-000000000002', 'web.pgtap_q1', 'found', 'true'::jsonb, 'website',
            'https://pgtap.invalid/about', 'two made-up accountants',
            '00000000-0000-0000-00a5-0000000000f1', now())$$,
  'quote_page_of_another_firm%',
  'a quote from the saved page of another firm is refused'
);
select lives_ok(
  $$insert into public.fact (firm_id, key, status, value, source, source_url, quote,
                             page_snapshot_id, fetched_at)
    values ('00000000-0000-0000-00a5-000000000001', 'web.pgtap_q2', 'found', 'true'::jsonb, 'website',
            'https://pgtap.invalid/about', E'two   made-up\n accountants',
            '00000000-0000-0000-00a5-0000000000f1', now())$$,
  'an exact piece of the page is accepted; runs of white space count as one space'
);
select throws_like(
  $$select public.save_website_facts('00000000-0000-0000-00a5-000000000001',
      '[{"key": "web.pgtap_q3", "status": "found", "value": true, "source_url": "https://pgtap.invalid/about",
         "quote": "We are three made-up accountants.", "page_snapshot_id": "00000000-0000-0000-00a5-0000000000f1",
         "fetched_at": "2026-12-28T00:00:00Z"}]'::jsonb, 'not_confirmed')$$,
  'quote_not_on_page%',
  'the function the app saves website facts with is held to the same rule'
);
select throws_like(
  $$insert into public.fact (firm_id, key, status, value, source, source_url, quote,
                             page_snapshot_id, fetched_at)
    values ('00000000-0000-0000-00a5-000000000001', 'web.pgtap_q4', 'found',
            '[{"sector": "retail", "quote": "We help every shop in town.",
               "page_snapshot_id": "00000000-0000-0000-00a5-0000000000f1"}]'::jsonb, 'website',
            'https://pgtap.invalid/about', 'two made-up accountants',
            '00000000-0000-0000-00a5-0000000000f1', now())$$,
  'quote_not_on_page%',
  'a quote inside a list value (one sector) is checked as well'
);
select throws_like(
  $$update public.fact set quote = 'We have 400 offices in every town.'
    where firm_id = '00000000-0000-0000-00a5-000000000001' and key = 'web.pgtap_q2'$$,
  'quote_not_on_page%',
  'a saved quote cannot be rewritten into words the page does not say'
);

select * from finish();
rollback;
