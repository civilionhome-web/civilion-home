-- =====================================================================
-- Migration 51: stage date changes must give a reason
--  * Stages are now saved with a "Save stages" button (the app no longer saves
--    a date as soon as it is typed).
--  * Once a stage's dates are saved, changing them (by anyone but the super
--    admin) is a request that must include a reason. The reason is shown on
--    the stage and sent to the super admin with the request.
-- Run once in Supabase -> SQL Editor, after migration 50. Safe to run again.
-- =====================================================================

alter table public.stages add column if not exists pending_reason text not null default '';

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
      new.pending_by := null; new.pending_by_name := ''; new.pending_at := null; new.pending_reason := '';
    end if;
    return new;
  end if;

  if (old.start_date is not null and new.start_date is distinct from old.start_date)
     or (old.end_date is not null and new.end_date is distinct from old.end_date) then
    -- a change to saved dates must say why
    if coalesce(trim(new.pending_reason), '') = '' then
      raise exception 'Please give the reason for changing the dates of "%".', new.name;
    end if;
    new.pending_reason := trim(new.pending_reason);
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
        || ' · by ' || coalesce(who, 'staff') || E'\nReason: ' || new.pending_reason,
        '/admin/project/' || new.project_id);
    end loop;
  else
    new.pending_reason := old.pending_reason;   -- not a date request: keep any waiting request's reason as it is
  end if;
  return new;
end;
$$;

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
         pending_by = null, pending_by_name = '', pending_at = null, pending_reason = ''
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
