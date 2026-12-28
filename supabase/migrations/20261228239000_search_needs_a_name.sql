-- Every record of something a person did carries who did it. search_run.started_by was the one
-- "who" column that could be empty. The app always fills it; now the database insists.
update search_run set started_by = 'unknown' where started_by is null or btrim(started_by) = '';
alter table search_run alter column started_by set not null;
alter table search_run add constraint search_run_started_by_not_blank check (btrim(started_by) <> '');
