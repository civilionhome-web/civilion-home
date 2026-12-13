-- =====================================================================
-- Migration 42: stage dates need the super admin, and late stages are flagged
--  * A stage's first start/end date can be set by admin or PM as before.
--    Once a date is set, changing or removing it by anyone other than the
--    super admin becomes a REQUEST: the old dates stay until the super admin
--    approves; the request is shown on the stage and sent to the super admin.
--    Deleting a stage that has dates is for the super admin only.
--  * Every morning at 9:15 am India time (7:45 Dubai) one alert per person,
--    listing every site, for stages that are:
--      - not started: start date passed, still Upcoming
--      - past the end date: end date passed, not Done
--      - no progress update: In progress, % not changed for 3 days
--    Sent to the super admin and admins (all sites) and each PM (own sites).
-- Run once in Supabase -> SQL Editor, after migration 41. Safe to run again.
-- =====================================================================

alter table public.stages add column if not exists date_change_pending boolean not null default false;
alter table public.stages add column if not exists pending_start date;
alter table public.stages add column if not exists pending_end date;
alter table public.stages add column if not exists pending_by uuid references public.profiles(id) on delete set null;
alter table public.stages add column if not exists pending_by_name text not null default '';
alter table public.stages add column if not exists pending_at timestamptz;
alter table public.stages add column if not exists progress_updated_at timestamptz not null default now();

-- Date changes after the first time → request for the super admin
create or replace function public.trg_stage_dates_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare who text; site text; s record;
begin
  -- the % or status changed: remember when, for the "no progress update" alert
  if new.progress is distinct from old.progress or new.status is distinct from old.status then
    new.progress_updated_at := now();
  end if;

  if current_setting('civ.stage_approve', true) = '1' or auth.uid() is null or public.is_super_admin() then
    if (new.start_date, new.end_date) is distinct from (old.start_date, old.end_date) then
      -- the super admin set the dates directly: any request is settled
      new.date_change_pending := false; new.pending_start := null; new.pending_end := null;
      new.pending_by := null; new.pending_by_name := ''; new.pending_at := null;
    end if;
    return new;
  end if;

  if (old.start_date is not null and new.start_date is distinct from old.start_date)
     or (old.end_date is not null and new.end_date is distinct from old.end_date) then
    select coalesce(nullif(full_name, ''), email, 'Staff') into who from public.profiles where id = auth.uid();
    new.date_change_pending := true;
    new.pending_start := new.start_date;
    new.pending_end := new.end_date;
    new.pending_by := auth.uid();
    new.pending_by_name := coalesce(who, '');
    new.pending_at := now();
    new.start_date := old.start_date;      -- keep the approved dates until the super admin agrees
    new.end_date := old.end_date;
    select name into site from public.projects where id = new.project_id;
    for s in select id from public.profiles where role = 'admin' and is_super loop
      perform public.notify_staff(s.id, 'plan_new', 'Stage dates change requested: ' || coalesce(site, 'site'),
        new.name || ': ' || coalesce(to_char(old.start_date, 'DD Mon'), '—') || ' – ' || coalesce(to_char(old.end_date, 'DD Mon'), '—')
        || ' → ' || coalesce(to_char(new.pending_start, 'DD Mon'), '—') || ' – ' || coalesce(to_char(new.pending_end, 'DD Mon'), '—')
        || ' · by ' || coalesce(who, 'staff'),
        '/admin/project/' || new.project_id);
    end loop;
  end if;
  return new;
end;
$$;
drop trigger if exists stage_dates_guard on public.stages;
create trigger stage_dates_guard before update on public.stages
  for each row execute function public.trg_stage_dates_guard();

-- Deleting a stage that has dates: super admin only
create or replace function public.trg_stage_delete_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (old.start_date is not null or old.end_date is not null)
     and auth.uid() is not null and not public.is_super_admin() then
    raise exception 'This stage has dates. Only the super admin can delete it.';
  end if;
  return old;
end;
$$;
drop trigger if exists stage_delete_guard on public.stages;
create trigger stage_delete_guard before delete on public.stages
  for each row execute function public.trg_stage_delete_guard();

-- Super admin approves or rejects a requested date change
create or replace function public.decide_stage_dates(p_stage uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = public as $$
declare s public.stages; site text;
begin
  if not public.is_super_admin() then raise exception 'Only the super admin can approve stage date changes.'; end if;
  select * into s from public.stages where id = p_stage for update;
  if s.id is null or not s.date_change_pending then raise exception 'There is no date change waiting for this stage.'; end if;
  if p_approve and s.pending_start is not null and s.pending_end is not null and s.pending_end < s.pending_start then
    raise exception 'The requested end date is before the start date.';
  end if;
  perform set_config('civ.stage_approve', '1', true);
  update public.stages
     set start_date = case when p_approve then s.pending_start else start_date end,
         end_date   = case when p_approve then s.pending_end   else end_date end,
         date_change_pending = false, pending_start = null, pending_end = null,
         pending_by = null, pending_by_name = '', pending_at = null
   where id = s.id;
  perform set_config('civ.stage_approve', '', true);
  select name into site from public.projects where id = s.project_id;
  if s.pending_by is not null then
    perform public.notify_staff(s.pending_by, 'plan_review',
      case when p_approve then 'Stage dates approved: ' else 'Stage dates not approved: ' end || coalesce(site, 'site'),
      s.name || ': ' || coalesce(to_char(s.pending_start, 'DD Mon'), '—') || ' – ' || coalesce(to_char(s.pending_end, 'DD Mon'), '—'),
      '/admin/project/' || s.project_id);
  end if;
end;
$$;
revoke all on function public.decide_stage_dates(uuid, boolean) from public, anon;
grant execute on function public.decide_stage_dates(uuid, boolean) to authenticated;

-- Morning alert: late or stalled stages, one alert per person
create or replace function public.stage_delay_alerts() returns int
language plpgsql security definer set search_path = public as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  u record; body text; n_sites int; n_items int; sent int := 0;
begin
  create temp table if not exists _late (project_id uuid, site text, pm uuid, line text) on commit drop;
  truncate _late;
  insert into _late
  select p.id, p.name, p.pm_id, x.line
    from public.projects p
    join lateral (
      select '• ' || s.name || ': not started (was due ' || to_char(s.start_date, 'DD Mon') || ', '
             || (today - s.start_date) || ' day' || case when today - s.start_date = 1 then '' else 's' end || ' late)' as line, s.position, 1 as o
        from public.stages s where s.project_id = p.id and s.status = 'upcoming' and s.start_date < today
      union all
      select '• ' || s.name || ': past end date (' || to_char(s.end_date, 'DD Mon') || ', '
             || (today - s.end_date) || ' day' || case when today - s.end_date = 1 then '' else 's' end || ' late, '
             || case when s.status = 'current' then s.progress || '% done' else 'not started' end || ')', s.position, 2
        from public.stages s where s.project_id = p.id and s.status <> 'done' and s.end_date < today
      union all
      select '• ' || s.name || ': no progress update for ' || extract(day from now() - s.progress_updated_at)::int
             || ' days (' || s.progress || '%)', s.position, 3
        from public.stages s where s.project_id = p.id and s.status = 'current'
         and s.progress_updated_at < now() - interval '3 days'
         and not (s.end_date is not null and s.end_date < today)       -- already listed as past end date
      order by 2, 3
    ) x on true
   where not p.archived;

  if not exists (select 1 from _late) then return 0; end if;

  for u in
    select pr.id, pr.role, pr.is_super from public.profiles pr
     where (pr.role = 'admin') or (pr.is_pm and exists (select 1 from _late l where l.pm = pr.id))
  loop
    select count(distinct project_id), count(*) into n_sites, n_items
      from _late l where u.role = 'admin' or l.pm = u.id;
    if n_items = 0 then continue; end if;
    select string_agg(site_block, E'\n\n' order by site) into body from (
      select l.site, l.site || E'\n' || string_agg(l.line, E'\n') as site_block
        from _late l where u.role = 'admin' or l.pm = u.id
       group by l.project_id, l.site
    ) b;
    perform public.notify_staff_now(u.id, 'stage_delay',
      'Stage delays: ' || n_items || ' stage' || case when n_items = 1 then '' else 's' end || ' at ' || n_sites || ' site' || case when n_sites = 1 then '' else 's' end,
      body, case when n_sites = 1 then '/admin/project/' || (select project_id from _late l where u.role = 'admin' or l.pm = u.id limit 1) else '/admin/alerts' end);
    sent := sent + 1;
  end loop;
  return sent;
end;
$$;
revoke all on function public.stage_delay_alerts() from public, anon, authenticated;

select cron.unschedule(jobname) from cron.job where jobname = 'stage-delay-alerts';
select cron.schedule('stage-delay-alerts', '45 3 * * *', $$select public.stage_delay_alerts()$$);
