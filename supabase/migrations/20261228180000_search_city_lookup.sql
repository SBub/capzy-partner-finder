-- Search: remember the second, looser name lookup (firm name + city) too,
-- so a repeat search does not pay Google for it again within 30 days.
alter table website_lookup add column city_lookup_at timestamptz;
