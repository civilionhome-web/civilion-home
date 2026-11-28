-- =====================================================================
-- Migration 29: changes after approval need the super admin, whoever makes them
--  Before: only STAFF changes to an approved day were sent to the super admin.
--  If the admin or a PM changed a plan (or added/removed a site-off) after
--  the day was approved, the approval stayed and the PDF could be made.
--  Now any change after approval by anyone except the super admin:
--   * marks the changed plan "changed after approval" (only the super admin
--     can approve it),
--   * removes the day's approval and locks the day,
--   * tells the super admin who changed which site.
--  Approving plans, or editing the client message of a site-off, is not a
--  change and does not lock the day.
-- Run once in Supabase -> SQL Editor, after migration 28. Safe to run again.
-- =====================================================================

create or replace function public.day_plan_super() returns trigger
language plpgsql security definer set search_path = public as $$
declare was_approved boolean; changed boolean;
begin
  if auth.uid() is null then return new; end if;
  was_approved := exists (select 1 from public.day_approvals where plan_date = new.plan_date)
                  or exists (select 1 from public.day_locks where plan_date = new.plan_date);
  if not public.can_approve(new.project_id) then
    -- staff: a change after the day was approved needs the super admin
    new.needs_super := (tg_op = 'UPDATE' and old.needs_super) or was_approved;
  elsif not public.is_super_admin() then
    -- admin / PM
    changed := tg_op = 'INSERT' or
      (new.tasks, new.materials, new.equipment, new.remarks, new.supervisor, new.start_time, new.project_id, new.plan_date)
        is distinct from (old.tasks, old.materials, old.equipment, old.remarks, old.supervisor, old.start_time, old.project_id, old.plan_date);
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
  return new;
end $$;

create or replace function public.trg_clear_day_approval() returns trigger
language plpgsql security definer set search_path = public as $$
declare d date; site text; who text; a record; n int; real_change boolean;
        today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if auth.uid() is null or public.is_super_admin() then return null; end if;
  if public.can_approve(coalesce(new.project_id, old.project_id)) then
    -- admin / PM: only a real change to the day counts (not approving, not the client message)
    if tg_op in ('INSERT', 'DELETE') then real_change := true;
    elsif tg_table_name = 'day_plans' then
      real_change := (new.tasks, new.materials, new.equipment, new.remarks, new.supervisor, new.start_time, new.project_id, new.plan_date)
        is distinct from (old.tasks, old.materials, old.equipment, old.remarks, old.supervisor, old.start_time, old.project_id, old.plan_date);
    else
      real_change := (new.status, new.leave_date, new.project_id) is distinct from (old.status, old.leave_date, old.project_id);
    end if;
    if not real_change then return null; end if;
  end if;
  if tg_table_name = 'day_plans' then d := coalesce(new.plan_date, old.plan_date);
  else d := coalesce(new.leave_date, old.leave_date); end if;
  delete from public.day_approvals where plan_date = d;
  get diagnostics n = row_count;
  if n > 0 then
    select name into site from public.projects where id = coalesce(new.project_id, old.project_id);
    select nullif(full_name, '') into who from public.profiles where id = auth.uid();
    insert into public.day_locks (plan_date, site) values (d, coalesce(site, ''))
      on conflict (plan_date) do update set site = case when public.day_locks.site like '%' || excluded.site || '%' then public.day_locks.site
                                                         else public.day_locks.site || ', ' || excluded.site end;
    for a in select id from public.profiles where role = 'admin' and is_super loop
      perform public.notify_staff(a.id, 'plan_new',
        case when d = today then 'Today''s plan changed: your approval needed (' else 'Plan changed after approval: your approval needed (' end || to_char(d, 'Dy DD Mon') || ')',
        'Changed after approval: ' || coalesce(site, 'a site') || coalesce(' by ' || who, '') || '. Only you (super admin) can approve the change and the day. Nobody can make the "'
          || case when d = today then 'Today running sites' when d = today + 1 then 'Tomorrow planned sites' else 'day plan' end
          || '" PDF until then.', '/admin/planner?date=' || d);
    end loop;
  end if;
  return null;
end $$;

create or replace function public.day_approval_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare d date := new.plan_date; waiting int; leaves int; missing text; lock record;
begin
  if auth.uid() is null then return new; end if;
  select * into lock from public.day_locks where plan_date = d;
  if found and not public.is_super_admin() then
    raise exception 'This day was changed after it was approved (%). Only the super admin can approve it again.', lock.site;
  end if;
  select count(*) into waiting from public.day_plans dp join public.projects p on p.id = dp.project_id and not p.archived
   where dp.plan_date = d and dp.status <> 'approved'
     and not exists (select 1 from public.site_leaves sl where sl.project_id = dp.project_id and sl.leave_date = d and sl.status = 'approved');
  if waiting > 0 then
    raise exception 'Approve every site first: % plan(s) are not approved yet.', waiting;
  end if;
  select count(*) into leaves from public.site_leaves where leave_date = d and status = 'pending';
  if leaves > 0 then
    raise exception 'Decide every site-off request first: % waiting.', leaves;
  end if;
  select string_agg(p.name, ', ' order by p.name) into missing from public.projects p
   where not p.archived
     and not exists (select 1 from public.day_plans dp where dp.project_id = p.id and dp.plan_date = d)
     and not exists (select 1 from public.site_leaves sl where sl.project_id = p.id and sl.leave_date = d and sl.status = 'approved');
  if missing is not null then
    raise exception 'Every site needs an approved plan or an approved site off. Missing: %', missing;
  end if;
  delete from public.day_locks where plan_date = d;
  return new;
end $$;
