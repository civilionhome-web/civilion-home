-- =====================================================================
-- Migration 41: one combined staff alert at fixed times, not one per site
--  * Site-by-site alerts (new day plan, site off requested / approved /
--    rejected, new weekly plan, plan approved / changed, hindrance, DPR
--    reviewed, variation approved by a client …) are held in a queue.
--  * At 10:00 am, 1:00 pm, 4:00 pm, 7:00 pm and 9:30 pm India time
--    (8:30, 11:30, 14:30, 17:30 and 20:00 Dubai) each person gets ONE alert
--    listing every site, grouped by type, e.g.
--      "Site off requested · 5: Davis, Liya, Santhosh, Deepesh, Arun
--  * Unchanged: reminders and summaries (already one per person), and lead
--    alerts (sent at once).
--  * New: when a client approves a variation, the super admin and the
--    project's PM get it in the next combined alert.
-- Run once in Supabase -> SQL Editor, after migration 40. Safe to run again.
-- =====================================================================

create table if not exists public.staff_alert_queue (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  kind        text not null,
  title       text not null,
  body        text not null default '',
  link        text not null default '/admin/planner',
  created_at  timestamptz not null default now()
);
create index if not exists staff_alert_queue_user_idx on public.staff_alert_queue (user_id, created_at);
alter table public.staff_alert_queue enable row level security;   -- no policies: only the server uses it
revoke all on public.staff_alert_queue from anon, authenticated;

-- Send one alert now (the old notify_staff)
create or replace function public.notify_staff_now(p_user uuid, p_kind text, p_title text, p_body text, p_link text default '/admin/planner')
returns void language plpgsql security definer set search_path = public, extensions as $$
declare nid uuid;
begin
  insert into public.staff_notifications (user_id, kind, title, body, link)
  values (p_user, p_kind, left(p_title, 140), left(coalesce(p_body, ''), 1500), p_link)
  returning id into nid;
  begin
    perform net.http_post(
      url := 'https://uflbaasiqfpafltbgfqf.supabase.co/functions/v1/notify',
      body := jsonb_build_object('staff_id', nid),
      headers := '{"Content-Type": "application/json"}'::jsonb);
  exception when others then null;
  end;
end;
$$;
revoke all on function public.notify_staff_now(uuid, text, text, text, text) from public, anon, authenticated;

-- Site-by-site kinds wait for the next combined alert; everything else goes now
create or replace function public.notify_staff(p_user uuid, p_kind text, p_title text, p_body text, p_link text default '/admin/planner')
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_kind in ('plan_new', 'plan_review', 'variation') then
    insert into public.staff_alert_queue (user_id, kind, title, body, link)
    values (p_user, p_kind, left(p_title, 200), left(coalesce(p_body, ''), 300), coalesce(p_link, '/admin/planner'));
  else
    perform public.notify_staff_now(p_user, p_kind, p_title, p_body, p_link);
  end if;
end;
$$;
revoke all on function public.notify_staff(uuid, text, text, text, text) from public, anon, authenticated;

-- Combine each person's queue into one alert
create or replace function public.flush_staff_alerts() returns int
language plpgsql security definer set search_path = public as $$
declare
  u record; g record;
  n_items int; title text; body text; link text; parts text[]; sent int := 0;
  max_id bigint;
begin
  select max(id) into max_id from public.staff_alert_queue;
  if max_id is null then return 0; end if;
  for u in select distinct user_id from public.staff_alert_queue where id <= max_id loop
    select count(*) into n_items from public.staff_alert_queue where user_id = u.user_id and id <= max_id;
    if n_items = 1 then
      -- only one thing happened: send it as it was written
      select q.title, q.body, q.link into title, body, link
        from public.staff_alert_queue q where q.user_id = u.user_id and q.id <= max_id;
    else
      parts := '{}'; body := '';
      for g in
        select split_part(q.title, ': ', 1) as grp,
               count(*) as n,
               min(q.id) as first_id,
               string_agg(coalesce(nullif(substr(q.title, length(split_part(q.title, ': ', 1)) + 3), ''), q.title), ', ' order by q.id) as sites,
               string_agg('• ' || coalesce(nullif(substr(q.title, length(split_part(q.title, ': ', 1)) + 3), ''), q.title)
                          || coalesce(' — ' || nullif(q.body, ''), ''), E'\n' order by q.id) as lines
          from public.staff_alert_queue q
         where q.user_id = u.user_id and q.id <= max_id
         group by 1 order by min(q.id)
      loop
        parts := parts || (g.grp || case when g.n > 1 then ' · ' || g.n else '' end);
        body := body || case when body = '' then '' else E'\n\n' end
                || g.grp || case when g.n > 1 then ' (' || g.n || ')' else '' end || E'\n' || g.lines;
      end loop;
      title := array_to_string(parts, ' | ');
      if array_length(parts, 1) = 1 then
        -- one type: "Site off requested · 5: Davis, Liya, …"
        select split_part(q.title, ': ', 1) || ' · ' || count(*) || ': '
               || string_agg(coalesce(nullif(substr(q.title, length(split_part(q.title, ': ', 1)) + 3), ''), q.title), ', ' order by q.id)
          into title from public.staff_alert_queue q where q.user_id = u.user_id and q.id <= max_id group by split_part(q.title, ': ', 1);
      end if;
      select case when count(distinct q.link) = 1 then min(q.link)
                  when bool_and(q.link like '/admin/planner%') then '/admin/planner'
                  else '/admin/alerts' end
        into link from public.staff_alert_queue q where q.user_id = u.user_id and q.id <= max_id;
    end if;
    perform public.notify_staff_now(u.user_id, 'plan_digest', title, body, link);
    delete from public.staff_alert_queue where user_id = u.user_id and id <= max_id;
    sent := sent + 1;
  end loop;
  return sent;
end;
$$;
revoke all on function public.flush_staff_alerts() from public, anon, authenticated;

-- 10:00, 13:00, 16:00, 19:00 and 21:30 India time
select cron.unschedule(jobname) from cron.job where jobname in ('staff-alert-digest', 'staff-alert-digest-night');
select cron.schedule('staff-alert-digest', '30 4,7,10,13 * * *', $$select public.flush_staff_alerts()$$);
select cron.schedule('staff-alert-digest-night', '0 16 * * *', $$select public.flush_staff_alerts()$$);

-- A client approved a variation → super admin and the project's PM, in the next combined alert
create or replace function public.trg_variation_staff_alert() returns trigger
language plpgsql security definer set search_path = public as $$
declare site text; pm uuid; o public.approval_options; r record;
begin
  if new.status = 'decided' and old.status is distinct from 'decided' then
    select name, pm_id into site, pm from public.projects where id = new.project_id;
    select * into o from public.approval_options where id = new.chosen_option_id;
    for r in select id from public.profiles
              where (role = 'admin' and is_super) or (id = pm and is_pm) loop
      begin
        perform public.notify_staff(r.id, 'variation', 'Variation approved: ' || coalesce(site, 'site'),
          concat_ws(' · ', nullif(new.reference, ''), new.title,
                    case when o.cost_delta > 0 then '+' || public.inr_text(o.cost_delta)
                         when o.cost_delta < 0 then public.inr_text(o.cost_delta) else 'no cost change' end,
                    'by ' || coalesce(nullif(new.decided_by_name, ''), 'client')),
          '/admin/project/' || new.project_id);
      exception when others then null;
      end;
    end loop;
  end if;
  return null;
end;
$$;
drop trigger if exists variation_staff_alert on public.approvals;
create trigger variation_staff_alert after update of status on public.approvals
  for each row execute function public.trg_variation_staff_alert();
