-- =====================================================================
-- Migration 45: "Office admin" job role
--  * Office admin = Staff access, shown as "Office admin" on the Team page.
--    Stored as role 'staff' + is_office_admin (so every Staff permission
--    works unchanged).
--  * Office admins get a copy of every alert the super admin gets, and the
--    morning stage delay alert for all sites, like admins.
--  * Can be chosen when adding a staff member (kept through the invite) or
--    on the Team list. Only admins can set it.
-- Run once in Supabase -> SQL Editor, after migration 44. Safe to run again.
-- =====================================================================
alter table public.profiles add column if not exists is_office_admin boolean not null default false;
alter table public.staff_invites add column if not exists office_admin boolean not null default false;

-- Only admins may change roles or the office admin flag; Office admin is a Staff role
create or replace function public.guard_role_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.role is distinct from old.role or new.is_office_admin is distinct from old.is_office_admin)
     and auth.uid() is not null and not public.is_admin() then
    raise exception 'Only an admin can change roles';
  end if;
  if new.id is distinct from old.id then
    raise exception 'id cannot change';
  end if;
  if new.role <> 'staff' then new.is_office_admin := false; end if;
  return new;
end;
$$;

-- New sign-in → profile with the invited role (and office admin flag)
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare inv public.staff_invites;
begin
  select * into inv from public.staff_invites where email = lower(coalesce(new.email, ''));
  insert into public.profiles (id, phone, email, role, full_name, is_office_admin)
  values (new.id, coalesce(new.phone, ''), coalesce(new.email, ''),
          coalesce(inv.role, 'client'), coalesce(inv.full_name, ''),
          coalesce(inv.office_admin, false) and coalesce(inv.role, 'client') = 'staff')
  on conflict (id) do nothing;
  return new;
end;
$$;

-- Add staff: role can be staff, office_admin or admin
create or replace function public.invite_staff(p_email text, p_name text, p_role text default 'staff')
returns text
language plpgsql security definer set search_path = public as $$
declare
  e text := lower(trim(coalesce(p_email, '')));
  n text := trim(coalesce(p_name, ''));
  r text := case when p_role = 'office_admin' then 'staff' else p_role end;
  office boolean := p_role = 'office_admin';
  existing uuid;
begin
  if not public.is_admin() then raise exception 'Only an admin can add staff'; end if;
  if e !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'Please enter a valid email address'; end if;
  if r not in ('staff', 'admin') then raise exception 'Role must be Staff, Office admin or Admin'; end if;

  insert into public.staff_invites (email, full_name, role, office_admin, invited_by)
  values (e, n, r, office, auth.uid())
  on conflict (email) do update set full_name = excluded.full_name, role = excluded.role, office_admin = excluded.office_admin;

  select id into existing from public.profiles where lower(email) = e;
  if existing is not null then
    if existing = auth.uid() then raise exception 'You cannot change your own role'; end if;
    update public.profiles
       set role = r, is_office_admin = office,
           full_name = case when n <> '' then n else full_name end
     where id = existing;
    return 'updated';
  end if;
  return 'invited';
end;
$$;
revoke all on function public.invite_staff(text, text, text) from public, anon;
grant execute on function public.invite_staff(text, text, text) to authenticated;

-- Copies of the super admin's alerts: admins and office admins
create or replace function public.notify_staff(p_user uuid, p_kind text, p_title text, p_body text, p_link text default '/admin/planner')
returns void language plpgsql security definer set search_path = public, extensions as $$
declare a record;
begin
  perform public.notify_staff_one(p_user, p_kind, p_title, p_body, p_link);
  if exists (select 1 from public.profiles where id = p_user and role = 'admin' and is_super) then
    for a in select id from public.profiles
              where ((role = 'admin' and not coalesce(is_super, false)) or (role = 'staff' and is_office_admin))
                and id <> p_user and id is distinct from auth.uid() loop
      perform public.notify_staff_one(a.id, p_kind, p_title, p_body, p_link);
    end loop;
  end if;
end;
$$;
revoke all on function public.notify_staff(uuid, text, text, text, text) from public, anon, authenticated;

-- Morning stage delay alert: office admins get all sites too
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
    select pr.id, (pr.role = 'admin' or coalesce(pr.is_office_admin, false)) as allsites from public.profiles pr
     where (pr.role = 'admin') or coalesce(pr.is_office_admin, false) or (pr.is_pm and exists (select 1 from _late l where l.pm = pr.id))
  loop
    select count(distinct project_id), count(*) into n_sites, n_items
      from _late l where u.allsites or l.pm = u.id;
    if n_items = 0 then continue; end if;
    select string_agg(site_block, E'\n\n' order by site) into body from (
      select l.site, l.site || E'\n' || string_agg(l.line, E'\n') as site_block
        from _late l where u.allsites or l.pm = u.id
       group by l.project_id, l.site
    ) b;
    perform public.notify_staff_now(u.id, 'stage_delay',
      'Stage delays: ' || n_items || ' stage' || case when n_items = 1 then '' else 's' end || ' at ' || n_sites || ' site' || case when n_sites = 1 then '' else 's' end,
      body, case when n_sites = 1 then '/admin/project/' || (select project_id from _late l where u.allsites or l.pm = u.id limit 1) else '/admin/alerts' end);
    sent := sent + 1;
  end loop;
  return sent;
end;
$$;
revoke all on function public.stage_delay_alerts() from public, anon, authenticated;
