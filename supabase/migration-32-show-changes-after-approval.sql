-- =====================================================================
-- Migration 32: show what changed after a day was approved
--  When a plan is changed (or a new plan added) after its day was approved,
--  the approved version is kept in day_plans.before_change, with who changed
--  it and when. The planner shows these sites first, with the old and new
--  side by side, until the super admin approves the change.
-- Run once in Supabase -> SQL Editor, after migration 31. Safe to run again.
-- =====================================================================
alter table public.day_plans add column if not exists before_change jsonb;
alter table public.day_plans add column if not exists changed_after_by uuid references public.profiles(id) on delete set null;
alter table public.day_plans add column if not exists changed_after_at timestamptz;

create or replace function public.day_plan_super() returns trigger
language plpgsql security definer set search_path = public as $$
declare was_approved boolean; changed boolean;
begin
  if auth.uid() is null then return new; end if;
  was_approved := exists (select 1 from public.day_approvals where plan_date = new.plan_date)
                  or exists (select 1 from public.day_locks where plan_date = new.plan_date);
  changed := tg_op = 'INSERT' or
    (new.tasks, new.materials, new.equipment, new.remarks, new.supervisor, new.start_time, new.project_id, new.plan_date)
      is distinct from (old.tasks, old.materials, old.equipment, old.remarks, old.supervisor, old.start_time, old.project_id, old.plan_date);
  if not public.can_approve(new.project_id) then
    -- staff: a change after the day was approved needs the super admin
    new.needs_super := (tg_op = 'UPDATE' and old.needs_super) or was_approved;
  elsif not public.is_super_admin() then
    -- admin / PM
    if changed and was_approved then
      new.needs_super := true;          -- their own change after approval: the super admin approves it
      new.status := 'submitted';
    elsif tg_op = 'UPDATE' then
      if old.needs_super and new.status = 'approved' and old.status is distinct from 'approved' then
        raise exception 'This plan was changed after the day was approved. Only the super admin can approve it.';
      end if;
      new.needs_super := old.needs_super;
    else
      new.needs_super := false;
    end if;
  elsif new.status = 'approved' then
    new.needs_super := false;   -- super admin approved the change
  end if;

  -- Keep the approved version, and who changed it, while the change waits for the super admin
  if new.needs_super and changed then
    if tg_op = 'UPDATE' and not old.needs_super then
      new.before_change := jsonb_build_object('tasks', old.tasks, 'materials', old.materials, 'equipment', old.equipment,
        'remarks', old.remarks, 'supervisor', old.supervisor, 'start_time', old.start_time);
    elsif tg_op = 'INSERT' then
      new.before_change := null;   -- a new plan: nothing approved before
    end if;
    new.changed_after_by := auth.uid();
    new.changed_after_at := now();
  elsif not new.needs_super then
    new.before_change := null; new.changed_after_by := null; new.changed_after_at := null;
  end if;
  return new;
end $$;
