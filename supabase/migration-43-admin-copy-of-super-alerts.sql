-- =====================================================================
-- Migration 43: the admin gets a copy of every alert the super admin gets
--  * Any staff alert sent to the super admin is also sent to each admin who
--    is not the super admin (leads, lead summary, plan approvals, stage date
--    requests, variations, combined site alerts …).
--  * No copy to the person who caused the alert, and no duplicates: if the
--    admin already gets the same alert, it is not sent twice.
--  * Combined (site-by-site) alerts still wait for the fixed times.
-- Run once in Supabase -> SQL Editor, after migration 42. Safe to run again.
-- =====================================================================

-- One person: skip an identical alert from the last 2 minutes, then queue or send
create or replace function public.notify_staff_one(p_user uuid, p_kind text, p_title text, p_body text, p_link text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if exists (select 1 from public.staff_alert_queue q
              where q.user_id = p_user and q.kind = p_kind and q.title = left(p_title, 200)
                and q.body = left(coalesce(p_body, ''), 300) and q.created_at > now() - interval '2 minutes')
     or exists (select 1 from public.staff_notifications n
              where n.user_id = p_user and n.kind = p_kind and n.title = left(p_title, 140)
                and n.body = left(coalesce(p_body, ''), 1500) and n.created_at > now() - interval '2 minutes') then
    return;
  end if;
  if p_kind in ('plan_new', 'plan_review', 'variation') then
    insert into public.staff_alert_queue (user_id, kind, title, body, link)
    values (p_user, p_kind, left(p_title, 200), left(coalesce(p_body, ''), 300), coalesce(p_link, '/admin/planner'));
  else
    perform public.notify_staff_now(p_user, p_kind, p_title, p_body, p_link);
  end if;
end;
$$;
revoke all on function public.notify_staff_one(uuid, text, text, text, text) from public, anon, authenticated;

create or replace function public.notify_staff(p_user uuid, p_kind text, p_title text, p_body text, p_link text default '/admin/planner')
returns void language plpgsql security definer set search_path = public, extensions as $$
declare a record;
begin
  perform public.notify_staff_one(p_user, p_kind, p_title, p_body, p_link);
  -- a copy for the admin(s) of anything the super admin gets
  if exists (select 1 from public.profiles where id = p_user and role = 'admin' and is_super) then
    for a in select id from public.profiles
              where role = 'admin' and not coalesce(is_super, false)
                and id <> p_user and id is distinct from auth.uid() loop
      perform public.notify_staff_one(a.id, p_kind, p_title, p_body, p_link);
    end loop;
  end if;
end;
$$;
revoke all on function public.notify_staff(uuid, text, text, text, text) from public, anon, authenticated;
