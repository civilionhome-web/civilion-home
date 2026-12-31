-- =====================================================================
-- Migration 53: work tracking — Employee role, role checklists, tasks
--  * New role "employee" for office staff who are not in site operations
--    (QS, store keeper, driver, marketing…). An employee sees only their own
--    work: no projects, no clients. They are not "staff" for any project data.
--  * Accountant (Staff + accountant tick), as in the Dubai app.
--  * Checklists: fixed daily duties per role (super admin, admin, office admin,
--    PM, accountant, site staff, employee) or for one person, with a "done by"
--    time and optional proof (photo or note). Ticked once per day per person.
--  * Tasks: the super admin, admins and office admins give anyone a task
--    (due date/time, priority, optional site, proof needed). The person marks
--    it in progress / done; the giver accepts it or sends it back.
--  * Alerts: new task, task done, accepted / sent back (at once); overdue
--    tasks (checked every 30 min); 7:30 pm India evening summary to the super
--    admin (admins and office admins get the usual copy).
-- Run once in Supabase -> SQL Editor, after migration 52. Safe to run again.
-- =====================================================================

-- ---------- roles -------------------------------------------------------
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('client', 'staff', 'admin', 'employee'));
alter table public.profiles add column if not exists job_title text not null default '';

alter table public.staff_invites drop constraint if exists staff_invites_role_check;
alter table public.staff_invites add constraint staff_invites_role_check check (role in ('staff', 'admin', 'employee'));
alter table public.staff_invites add column if not exists job_title text not null default '';

-- Accountant (same as the Dubai app: Staff + accountant tick)
alter table public.profiles add column if not exists is_accountant boolean not null default false;
create or replace function public.guard_accountant_flag() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.is_accountant is distinct from old.is_accountant
     and auth.uid() is not null and not public.is_admin() then
    raise exception 'Only an admin can change who is an accountant';
  end if;
  if new.role not in ('staff', 'admin') then new.is_accountant := false; end if;
  return new;
end $$;
drop trigger if exists guard_accountant_flag on public.profiles;
create trigger guard_accountant_flag before update on public.profiles
  for each row execute function public.guard_accountant_flag();

create or replace function public.is_accountant() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles
                  where id = auth.uid() and is_accountant and role in ('staff', 'admin'));
$$;
grant execute on function public.is_accountant() to authenticated;

create table if not exists public.accountant_invites (
  email      text primary key check (email = lower(trim(email)) and email like '%@%'),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.accountant_invites enable row level security;
grant select, insert, update, delete on public.accountant_invites to authenticated;
drop policy if exists "accountant invites admin" on public.accountant_invites;
create policy "accountant invites admin" on public.accountant_invites for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create or replace function public.accountant_invite_on_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email is not null and new.role in ('staff', 'admin')
     and exists (select 1 from public.accountant_invites where email = lower(new.email)) then
    new.is_accountant := true;
    delete from public.accountant_invites where email = lower(new.email);
  end if;
  return new;
end $$;
drop trigger if exists accountant_invite_on_profile on public.profiles;
create trigger accountant_invite_on_profile before insert on public.profiles
  for each row execute function public.accountant_invite_on_profile();

-- new users: role (now also employee) and job title from the invite
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare inv public.staff_invites;
begin
  select * into inv from public.staff_invites where email = lower(coalesce(new.email, ''));
  insert into public.profiles (id, phone, email, role, full_name, is_office_admin, job_title)
  values (new.id, coalesce(new.phone, ''), coalesce(new.email, ''),
          coalesce(inv.role, 'client'), coalesce(inv.full_name, ''),
          coalesce(inv.office_admin, false) and coalesce(inv.role, 'client') = 'staff',
          coalesce(inv.job_title, ''))
  on conflict (id) do nothing;
  return new;
end;
$$;

-- invite: Staff, Office admin, Admin, or Employee (with a job title)
drop function if exists public.invite_staff(text, text, text, text);
create or replace function public.invite_staff(p_email text, p_name text, p_role text default 'staff', p_job text default '')
returns text
language plpgsql security definer set search_path = public as $$
declare
  e text := lower(trim(coalesce(p_email, '')));
  n text := trim(coalesce(p_name, ''));
  j text := trim(coalesce(p_job, ''));
  r text := case when p_role = 'office_admin' then 'staff' else p_role end;
  office boolean := p_role = 'office_admin';
  existing uuid;
begin
  if not public.is_admin() then raise exception 'Only an admin can add staff'; end if;
  if e !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'Please enter a valid email address'; end if;
  if r not in ('staff', 'admin', 'employee') then raise exception 'Role must be Staff, Office admin, Admin or Employee'; end if;

  insert into public.staff_invites (email, full_name, role, office_admin, job_title, invited_by)
  values (e, n, r, office, j, auth.uid())
  on conflict (email) do update set full_name = excluded.full_name, role = excluded.role,
    office_admin = excluded.office_admin, job_title = excluded.job_title;

  select id into existing from public.profiles where lower(email) = e;
  if existing is not null then
    if existing = auth.uid() then raise exception 'You cannot change your own role'; end if;
    update public.profiles
       set role = r, is_office_admin = office,
           full_name = case when n <> '' then n else full_name end,
           job_title = case when j <> '' then j else job_title end
     where id = existing;
    return 'updated';
  end if;
  return 'invited';
end;
$$;
revoke all on function public.invite_staff(text, text, text, text) from public, anon;
grant execute on function public.invite_staff(text, text, text, text) to authenticated;
-- the 3-argument call still works (job title empty)
create or replace function public.invite_staff(p_email text, p_name text, p_role text)
returns text language sql security definer set search_path = public as $$
  select public.invite_staff(p_email, p_name, p_role, '');
$$;
revoke all on function public.invite_staff(text, text, text) from public, anon;
grant execute on function public.invite_staff(text, text, text) to authenticated;

-- everyone who is not a client can read the team list (names on tasks)
drop policy if exists "read own profile or staff reads all" on public.profiles;
create policy "read own profile or staff reads all" on public.profiles
  for select to authenticated using (id = auth.uid() or public.is_staff());

-- ---------- who is who --------------------------------------------------
-- the checklist groups a person belongs to
create or replace function public.role_keys(p_user uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select array_remove(array[
    case when p.role = 'admin' and coalesce(p.is_super, false) then 'super' end,
    case when p.role = 'admin' and not coalesce(p.is_super, false) then 'admin' end,
    case when p.role = 'staff' and p.is_office_admin then 'office_admin' end,
    case when p.role in ('staff', 'admin') and p.is_accountant then 'accountant' end,
    case when p.role in ('staff', 'admin') and p.is_pm then 'pm' end,
    case when p.role = 'staff' and not p.is_office_admin and not p.is_accountant then 'staff' end,
    case when p.role = 'employee' then 'employee' end
  ], null)
  from public.profiles p where p.id = p_user;
$$;
grant execute on function public.role_keys(uuid) to authenticated;

-- super admin, admins and office admins give tasks and set checklists
create or replace function public.is_work_manager() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles
                  where id = auth.uid() and (role = 'admin' or (role = 'staff' and is_office_admin)));
$$;
grant execute on function public.is_work_manager() to authenticated;

-- where a person's work screen is
create or replace function public.work_link(p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when (select role from public.profiles where id = p_user) = 'employee' then '/me' else '/admin/my-work' end;
$$;

-- ---------- checklists --------------------------------------------------
create table if not exists public.work_checklist_items (
  id          uuid primary key default gen_random_uuid(),
  target_role text check (target_role in ('super', 'admin', 'office_admin', 'accountant', 'pm', 'staff', 'employee')),
  target_user uuid references public.profiles(id) on delete cascade,
  title       text not null,
  due_time    time,
  needs_proof boolean not null default false,
  weekdays    int[] not null default '{1,2,3,4,5,6}',      -- ISO: 1 = Monday … 7 = Sunday
  position    int not null default 0,
  active      boolean not null default true,
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  check (target_role is not null or target_user is not null)
);
alter table public.work_checklist_items enable row level security;
grant select, insert, update, delete on public.work_checklist_items to authenticated;
drop policy if exists "checklist read" on public.work_checklist_items;
create policy "checklist read" on public.work_checklist_items for select to authenticated
  using (public.is_work_manager() or target_user = auth.uid() or target_role = any (public.role_keys(auth.uid())));
drop policy if exists "checklist manage" on public.work_checklist_items;
create policy "checklist manage" on public.work_checklist_items for all to authenticated
  using (public.is_work_manager()) with check (public.is_work_manager());

create table if not exists public.work_checklist_ticks (
  id         uuid primary key default gen_random_uuid(),
  item_id    uuid not null references public.work_checklist_items(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  day        date not null,
  done_at    timestamptz not null default now(),
  note       text not null default '',
  photo_path text,
  unique (item_id, user_id, day)
);
create index if not exists work_ticks_day on public.work_checklist_ticks (day, user_id);
alter table public.work_checklist_ticks enable row level security;
grant select, insert, update, delete on public.work_checklist_ticks to authenticated;
drop policy if exists "ticks read" on public.work_checklist_ticks;
create policy "ticks read" on public.work_checklist_ticks for select to authenticated
  using (user_id = auth.uid() or public.is_work_manager());
drop policy if exists "ticks own" on public.work_checklist_ticks;
create policy "ticks own" on public.work_checklist_ticks for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists "ticks own update" on public.work_checklist_ticks;
create policy "ticks own update" on public.work_checklist_ticks for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "ticks own delete" on public.work_checklist_ticks;
create policy "ticks own delete" on public.work_checklist_ticks for delete to authenticated
  using (user_id = auth.uid());

-- a tick is for today only, with the server's time (no back-dating)
create or replace function public.trg_work_tick_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;
  new.day := (now() at time zone 'Asia/Kolkata')::date;
  new.done_at := now();
  return new;
end $$;
drop trigger if exists work_tick_guard on public.work_checklist_ticks;
create trigger work_tick_guard before insert or update on public.work_checklist_ticks
  for each row execute function public.trg_work_tick_guard();

-- ---------- tasks ---------------------------------------------------------
create table if not exists public.work_tasks (
  id                 uuid primary key default gen_random_uuid(),
  title              text not null,
  details            text not null default '',
  assigned_to        uuid not null references public.profiles(id) on delete cascade,
  assigned_by        uuid references public.profiles(id) on delete set null,
  assigned_by_name   text not null default '',
  project_id         uuid references public.projects(id) on delete set null,
  due_at             timestamptz,
  priority           text not null default 'normal' check (priority in ('normal', 'high', 'urgent')),
  needs_proof        boolean not null default false,
  status             text not null default 'todo' check (status in ('todo', 'in_progress', 'done', 'accepted', 'returned')),
  done_note          text not null default '',
  done_photo         text,
  done_at            timestamptz,
  review_note        text not null default '',
  reviewed_at        timestamptz,
  overdue_alerted_at timestamptz,
  created_at         timestamptz not null default now()
);
create index if not exists work_tasks_to on public.work_tasks (assigned_to, status);
create index if not exists work_tasks_due on public.work_tasks (due_at) where status in ('todo', 'in_progress', 'returned');
alter table public.work_tasks enable row level security;
grant select, insert, update, delete on public.work_tasks to authenticated;
drop policy if exists "tasks read" on public.work_tasks;
create policy "tasks read" on public.work_tasks for select to authenticated
  using (assigned_to = auth.uid() or assigned_by = auth.uid() or public.is_work_manager());
drop policy if exists "tasks give" on public.work_tasks;
create policy "tasks give" on public.work_tasks for insert to authenticated
  with check (public.is_work_manager());
drop policy if exists "tasks update" on public.work_tasks;
create policy "tasks update" on public.work_tasks for update to authenticated
  using (assigned_to = auth.uid() or public.is_work_manager())
  with check (assigned_to = auth.uid() or public.is_work_manager());
drop policy if exists "tasks delete" on public.work_tasks;
create policy "tasks delete" on public.work_tasks for delete to authenticated
  using (public.is_work_manager());

-- what each side may change, and the alerts that go with it
create or replace function public.trg_work_task_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); mgr boolean := public.is_work_manager();
begin
  if tg_op = 'INSERT' then
    if me is not null then
      new.assigned_by := me;
      select coalesce(nullif(full_name, ''), email, 'Office') into new.assigned_by_name from public.profiles where id = me;
    end if;
    new.status := 'todo'; new.done_at := null; new.reviewed_at := null;
    return new;
  end if;
  if me is null then return new; end if;

  -- the person doing it: only the status (todo / in progress / done) and their own note and photo
  if new.assigned_to = me and not mgr then
    if (new.title, new.details, new.assigned_to, new.project_id, new.due_at, new.priority, new.needs_proof, new.review_note)
       is distinct from (old.title, old.details, old.assigned_to, old.project_id, old.due_at, old.priority, old.needs_proof, old.review_note) then
      raise exception 'Only the person who gave the task can change it.';
    end if;
    if new.status not in ('todo', 'in_progress', 'done') then raise exception 'You can mark the task in progress or done.'; end if;
    if old.status = 'accepted' then raise exception 'This task is already accepted.'; end if;
  end if;

  if new.status = 'done' and old.status is distinct from 'done' then
    if new.needs_proof and coalesce(trim(new.done_note), '') = '' and new.done_photo is null then
      raise exception 'This task needs proof: add a photo or a note.';
    end if;
    new.done_at := now();
  end if;
  if new.status in ('accepted', 'returned') and old.status is distinct from new.status then
    if not mgr then raise exception 'Only the super admin, an admin or an office admin can accept or send back a task.'; end if;
    new.reviewed_at := now();
  end if;
  if new.due_at is distinct from old.due_at then new.overdue_alerted_at := null; end if;
  return new;
end $$;
drop trigger if exists work_task_guard on public.work_tasks;
create trigger work_task_guard before insert or update on public.work_tasks
  for each row execute function public.trg_work_task_guard();

create or replace function public.trg_work_task_alerts() returns trigger
language plpgsql security definer set search_path = public as $$
declare who text; due text; site text;
begin
  due := case when new.due_at is null then '' else ' · due ' || to_char(new.due_at at time zone 'Asia/Kolkata', 'Dy DD Mon, HH12:MI am') end;
  select name into site from public.projects where id = new.project_id;
  begin
    if tg_op = 'INSERT' then
      if new.assigned_to is distinct from new.assigned_by then
        perform public.notify_staff_now(new.assigned_to, 'task',
          case new.priority when 'urgent' then 'URGENT task: ' when 'high' then 'Important task: ' else 'New task: ' end || new.title,
          'From ' || new.assigned_by_name || due || coalesce(' · ' || site, '') || case when new.details <> '' then E'\n' || left(new.details, 300) else '' end,
          public.work_link(new.assigned_to));
      end if;
    elsif new.status is distinct from old.status then
      select coalesce(nullif(full_name, ''), 'Someone') into who from public.profiles where id = new.assigned_to;
      if new.status = 'done' and new.assigned_by is not null and new.assigned_by <> new.assigned_to then
        perform public.notify_staff_now(new.assigned_by, 'task', 'Task done: ' || new.title,
          who || case when new.done_note <> '' then ': ' || left(new.done_note, 300) else '' end || ' · check and accept it', '/admin/work?tab=tasks');
      elsif new.status = 'accepted' then
        perform public.notify_staff_now(new.assigned_to, 'task', 'Task accepted: ' || new.title,
          'Well done' || case when new.review_note <> '' then ' · ' || left(new.review_note, 300) else '' end, public.work_link(new.assigned_to));
      elsif new.status = 'returned' then
        perform public.notify_staff_now(new.assigned_to, 'task', 'Task sent back: ' || new.title,
          coalesce(nullif(new.review_note, ''), 'Please check it again.') || due, public.work_link(new.assigned_to));
      end if;
    end if;
  exception when others then null;   -- an alert problem never blocks the task
  end;
  return null;
end $$;
drop trigger if exists work_task_alerts on public.work_tasks;
create trigger work_task_alerts after insert or update on public.work_tasks
  for each row execute function public.trg_work_task_alerts();

-- ---------- proof photos ---------------------------------------------------
insert into storage.buckets (id, name, public) values ('work', 'work', false) on conflict (id) do nothing;
drop policy if exists "work upload own" on storage.objects;
create policy "work upload own" on storage.objects for insert to authenticated
  with check (bucket_id = 'work' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "work read" on storage.objects;
create policy "work read" on storage.objects for select to authenticated
  using (bucket_id = 'work' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_work_manager()));

-- ---------- overdue tasks (every 30 min) -----------------------------------
create or replace function public.work_overdue_alerts() returns int
language plpgsql security definer set search_path = public as $$
declare t record; who text; n int := 0;
begin
  for t in select * from public.work_tasks
            where status in ('todo', 'in_progress', 'returned') and due_at is not null and due_at < now()
              and overdue_alerted_at is null loop
    select coalesce(nullif(full_name, ''), 'Someone') into who from public.profiles where id = t.assigned_to;
    begin
      perform public.notify_staff_now(t.assigned_to, 'task', 'Task overdue: ' || t.title,
        'It was due ' || to_char(t.due_at at time zone 'Asia/Kolkata', 'Dy DD Mon, HH12:MI am') || '. Finish it or tell ' || t.assigned_by_name || '.',
        public.work_link(t.assigned_to));
      if t.assigned_by is not null and t.assigned_by <> t.assigned_to then
        perform public.notify_staff_now(t.assigned_by, 'task', 'Task overdue: ' || t.title,
          who || ' has not finished it (due ' || to_char(t.due_at at time zone 'Asia/Kolkata', 'Dy DD Mon, HH12:MI am') || ').', '/admin/work?tab=tasks');
      end if;
    exception when others then null;
    end;
    update public.work_tasks set overdue_alerted_at = now() where id = t.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.work_overdue_alerts() from public, anon, authenticated;

-- ---------- evening summary (7:30 pm India) ---------------------------------
create or replace function public.work_evening_summary() returns int
language plpgsql security definer set search_path = public as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  dow int := extract(isodow from (now() at time zone 'Asia/Kolkata'))::int;
  p record; lines text[] := '{}'; tot int; done int; late int; open_t int; over_t int; s record; n int := 0;
  all_done int := 0; people int := 0;
begin
  for p in select id, coalesce(nullif(full_name, ''), email, 'Staff') as name from public.profiles
            where role in ('staff', 'admin', 'employee') order by full_name loop
    select count(*), count(t.id), count(t.id) filter (where i.due_time is not null and (t.done_at at time zone 'Asia/Kolkata')::time > i.due_time)
      into tot, done, late
      from public.work_checklist_items i
      left join public.work_checklist_ticks t on t.item_id = i.id and t.user_id = p.id and t.day = today
     where i.active and dow = any (i.weekdays)
       and (i.target_user = p.id or (i.target_user is null and i.target_role = any (public.role_keys(p.id))));
    select count(*) filter (where status in ('todo', 'in_progress', 'returned')),
           count(*) filter (where status in ('todo', 'in_progress', 'returned') and due_at < now())
      into open_t, over_t from public.work_tasks where assigned_to = p.id;
    if tot = 0 and open_t = 0 then continue; end if;
    people := people + 1;
    if tot > 0 and done = tot and over_t = 0 then all_done := all_done + 1; end if;
    lines := lines || ('• ' || p.name || ': '
      || case when tot > 0 then done || '/' || tot || ' duties' || case when late > 0 then ' (' || late || ' late)' else '' end else 'no duties' end
      || case when over_t > 0 then ' · ' || over_t || ' task' || case when over_t = 1 then '' else 's' end || ' OVERDUE'
              when open_t > 0 then ' · ' || open_t || ' open task' || case when open_t = 1 then '' else 's' end else '' end);
  end loop;
  if people = 0 then return 0; end if;
  for s in select id from public.profiles where role = 'admin' and is_super loop
    perform public.notify_staff(s.id, 'work_summary',
      'Team work today: ' || all_done || ' of ' || people || ' all done',
      array_to_string(lines, E'\n'), '/admin/work');
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.work_evening_summary() from public, anon, authenticated;

-- schedules (pg_cron is in UTC): every 30 min; 7:30 pm India = 14:00 UTC
do $do$
begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('work-overdue', 'work-summary');
  perform cron.schedule('work-overdue', '*/30 * * * *', 'select public.work_overdue_alerts()');
  perform cron.schedule('work-summary', '0 14 * * *', 'select public.work_evening_summary()');
end $do$;
