-- =====================================================================
-- Migration 49: "Changes asked" on a day plan reaches the person at once
--  Since migration 41 the "Changes asked" and "Plan approved" alerts waited
--  for the next combined alert time. Now:
--   * "Changes asked" always goes immediately (they have to act on it)
--   * "Plan approved" goes immediately for today's plan; later days still
--     go with the combined alerts
--  Also sends any "Changes asked" alert that is still waiting in the queue.
-- Run once in Supabase -> SQL Editor, after migration 48. Safe to run again.
-- =====================================================================

create or replace function public.trg_day_plan_alerts() returns trigger
language plpgsql security definer set search_path = public as $$
declare site text; who text; a record; when_txt text;
begin
  select name into site from public.projects where id = new.project_id;
  select coalesce(nullif(full_name, ''), email, 'Staff') into who from public.profiles where id = new.created_by;
  when_txt := to_char(new.plan_date, 'Dy DD Mon');
  if tg_op = 'INSERT' or (old.status <> 'submitted' and new.status = 'submitted') then
    -- tell admins (except the one who wrote it)
    for a in select id from public.profiles where (role = 'admin' or id = (select pm_id from public.projects where id = new.project_id)) and id is distinct from new.created_by loop
      perform public.notify_staff(a.id, 'plan_new',
        case when tg_op = 'INSERT' then 'New day plan: ' else 'Day plan updated: ' end || site,
        who || ' · ' || when_txt || ' · ' || jsonb_array_length(new.tasks) || ' work(s)', '/admin/planner?date=' || new.plan_date);
    end loop;
  elsif tg_op = 'UPDATE' and new.status is distinct from old.status and new.created_by is not null
        and new.created_by is distinct from auth.uid() then
    if new.status = 'approved' then
      if new.plan_date <= (now() at time zone 'Asia/Kolkata')::date then   -- today's plan: tell them now
        perform public.notify_staff_now(new.created_by, 'plan_review', 'Plan approved: ' || site,
          when_txt || coalesce(' · ' || nullif(new.admin_note, ''), ''), '/admin/planner?date=' || new.plan_date);
      else
        perform public.notify_staff(new.created_by, 'plan_review', 'Plan approved: ' || site,
          when_txt || coalesce(' · ' || nullif(new.admin_note, ''), ''), '/admin/planner?date=' || new.plan_date);
      end if;
    elsif new.status = 'changes' then
      -- changes asked always goes at once: the person has to act on it
      perform public.notify_staff_now(new.created_by, 'plan_review', 'Changes asked: ' || site,
        when_txt || ' · ' || coalesce(nullif(new.admin_note, ''), 'Open the planner to see what to change.'), '/admin/planner?date=' || new.plan_date);
    end if;
  end if;
  return null;
end;
$$;

-- send the "Changes asked" alerts that are still waiting
do $do$
declare q record;
begin
  for q in select * from public.staff_alert_queue where kind = 'plan_review' and title like 'Changes asked:%' order by id loop
    perform public.notify_staff_now(q.user_id, q.kind, q.title, q.body, q.link);
    delete from public.staff_alert_queue where id = q.id;
  end loop;
end $do$;
