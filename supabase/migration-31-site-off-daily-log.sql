-- =====================================================================
-- Migration 31: a site that is off gets its daily log filled in automatically
--  On the day of an approved site-off, the site's daily log reads
--  "Site off today: <message to client (or the reason)>", so the client's
--  daily log has no empty days.
--  * Made at 6 am IST for that day's approved site-offs, or straight away
--    when a site-off for today (or an earlier day) is approved.
--  * Not made if staff already posted a log for that site and day.
--  * Changing the client message updates it; rejecting or deleting the
--    site-off removes it (unless staff added photos to it).
--  * No extra "new daily log" notification: the client already got the
--    site-off notice.
-- Run once in Supabase -> SQL Editor, after migration 30. Safe to run again.
-- =====================================================================
alter table public.site_logs add column if not exists site_off boolean not null default false;
alter table public.site_logs add column if not exists leave_id uuid references public.site_leaves(id) on delete set null;

create or replace function public.site_off_log_text(l public.site_leaves) returns text
language sql immutable as $$
  select 'Site off today: ' || coalesce(nullif(btrim(l.client_message), ''), nullif(btrim(l.reason), ''), 'no work at site');
$$;

-- Make the site-off logs for one day. Returns how many were made.
create or replace function public.make_site_off_logs(d date) returns int
language plpgsql security definer set search_path = public as $$
declare l public.site_leaves; n int := 0;
begin
  for l in select sl.* from public.site_leaves sl join public.projects p on p.id = sl.project_id and not p.archived
            where sl.leave_date = d and sl.status = 'approved'
              and not exists (select 1 from public.site_logs g where g.project_id = sl.project_id and g.log_date = d) loop
    insert into public.site_logs (project_id, log_date, weather, workers, work_done, site_off, leave_id, created_by)
    values (l.project_id, d, '', 0, public.site_off_log_text(l), true, l.id, null);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.make_site_off_logs(date) from public, anon, authenticated;

-- Keep the auto log in step with the site-off
create or replace function public.trg_site_off_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare today date := (now() at time zone 'Asia/Kolkata')::date; r public.site_leaves;
begin
  -- remove the auto log when the site-off is deleted (BEFORE, while leave_id still points here),
  -- no longer approved, or moved to another day or site
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and (new.status <> 'approved' or new.leave_date <> old.leave_date or new.project_id <> old.project_id)) then
    delete from public.site_logs g
     where g.leave_id = old.id and g.site_off
       and not exists (select 1 from public.site_log_photos ph where ph.log_id = g.id);
  end if;
  if tg_op = 'DELETE' then return old; end if;
  r := new;
  if r.status = 'approved' then
    -- new message: update the auto log's text
    update public.site_logs g set work_done = public.site_off_log_text(r)
     where g.leave_id = r.id and g.site_off and g.work_done is distinct from public.site_off_log_text(r);
    -- site-off for today or earlier: make the log now
    if r.leave_date <= today
       and not exists (select 1 from public.site_logs g where g.project_id = r.project_id and g.log_date = r.leave_date) then
      insert into public.site_logs (project_id, log_date, weather, workers, work_done, site_off, leave_id, created_by)
      values (r.project_id, r.leave_date, '', 0, public.site_off_log_text(r), true, r.id, null);
    end if;
  end if;
  return null;
end $$;
drop trigger if exists site_off_log on public.site_leaves;
create trigger site_off_log after insert or update on public.site_leaves
  for each row execute function public.trg_site_off_log();
drop trigger if exists site_off_log_del on public.site_leaves;
create trigger site_off_log_del before delete on public.site_leaves
  for each row execute function public.trg_site_off_log();

-- No "new daily log" notification for the automatic site-off log
create or replace function public.trg_notify_site_logs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.site_off then return null; end if;
  perform public.notify(new.project_id, 'log', 'Daily site log · ' || to_char(new.log_date, 'DD Mon'),
    new.work_done, '/site-log');
  return null;
end;
$$;

-- 6:00 am IST = 00:30 UTC
do $$ begin perform cron.unschedule('site-off-logs'); exception when others then null; end $$;
select cron.schedule('site-off-logs', '30 0 * * *', $c$select public.make_site_off_logs((now() at time zone 'Asia/Kolkata')::date)$c$);

-- Today's site-offs, approved before this update
select public.make_site_off_logs((now() at time zone 'Asia/Kolkata')::date);
