-- Correction to set_practice_keys: every firm of a practice with sisters carries the key,
-- the firm whose id is the key included. Before, that one firm was saved without a key and
-- so did not see its sisters. A firm alone still has no key (the app sends null for it).
create or replace function set_practice_keys(p_keys jsonb) returns int language plpgsql as $$
declare v_changed int;
begin
  update firm f
     set practice_key = k.key
    from (select (e->>'firm_id')::uuid as firm_id, e->>'key' as key
            from jsonb_array_elements(p_keys) e) k
   where f.id = k.firm_id and f.practice_key is distinct from k.key;
  get diagnostics v_changed = row_count;
  return v_changed;
end $$;
