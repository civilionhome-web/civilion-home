-- =====================================================================
-- Migration 30: history of stage date changes
--  Every change to a stage's name or start/end date, and every deleted
--  stage, is recorded with who did it and when, so a lost date can be
--  traced and put back.
-- Run once in Supabase -> SQL Editor, after migration 29. Safe to run again.
-- =====================================================================
create table if not exists public.stage_changes (
  id          bigint generated always as identity primary key,
  stage_id    uuid not null,
  project_id  uuid not null,
  stage_name  text not null default '',
  action      text not null,              -- 'update' or 'delete'
  old_start   date, new_start date,
  old_end     date, new_end   date,
  old_name    text, new_name  text,
  changed_by  uuid,
  changed_at  timestamptz not null default now()
);
create index if not exists stage_changes_project on public.stage_changes (project_id, changed_at desc);
alter table public.stage_changes enable row level security;
drop policy if exists stage_changes_staff_read on public.stage_changes;
create policy stage_changes_staff_read on public.stage_changes for select using (public.is_staff());

create or replace function public.trg_stage_history() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    insert into public.stage_changes (stage_id, project_id, stage_name, action, old_start, old_end, old_name, changed_by)
    values (old.id, old.project_id, old.name, 'delete', old.start_date, old.end_date, old.name, auth.uid());
    return old;
  end if;
  if (new.start_date, new.end_date, new.name) is distinct from (old.start_date, old.end_date, old.name) then
    insert into public.stage_changes (stage_id, project_id, stage_name, action, old_start, new_start, old_end, new_end, old_name, new_name, changed_by)
    values (new.id, new.project_id, new.name, 'update', old.start_date, new.start_date, old.end_date, new.end_date,
            nullif(old.name, new.name), case when old.name is distinct from new.name then new.name end, auth.uid());
  end if;
  return new;
end $$;
drop trigger if exists stage_history on public.stages;
create trigger stage_history after update or delete on public.stages
  for each row execute function public.trg_stage_history();
