-- =====================================================================
-- DUBAI ONLY - D06: labour time sheets and staff attendance
--  Run on the Dubai database only, after D01-D05. Never run on Kerala,
--  never pass through make-company-sql.mjs.
--
--  LABOUR TIME SHEETS
--  * labourers: name, code, trade, daily wage. Admins and accountants manage
--    them and see wages; supervisors pick names from labourer_picklist
--    (no wages).
--  * A supervisor (any staff) fills one sheet per site per day: for each
--    labourer present / absent / leave, time in, time out, break.
--  * The server works out the pay (nobody can type a wage or OT figure):
--      hourly rate = daily wage / 8
--      ordinary day: first 8 worked hours = basic; hours after that = OT x1.25,
--                    except OT between 10 pm and 4 am = x1.5
--      Friday or a public holiday (public_holidays): every worked hour x1.5
--  * Flow: draft -> submitted -> admin approved -> approved (accountant).
--    Admin or accountant can send it back with a note ("returned"); the
--    supervisor fixes and resubmits. Approved sheets are locked; the super
--    admin can reopen one.
--  * A labourer can be on only one sheet per day.
--  * Supervisors see hours, not wages. Admins and accountants see wages.
--
--  STAFF ATTENDANCE
--  * Staff tap Check in / Check out: server time and phone location saved.
--  * Admins and accountants see everyone and can correct or mark a day
--    (present / half day / absent / leave / off) with a note; the change
--    is recorded with who made it.
--  * hr_settings: work start time and grace minutes for "late".
-- Safe to run again.
-- =====================================================================

-- ---------------------------------------------------------------- labourers
create table if not exists public.labourers (
  id          uuid primary key default gen_random_uuid(),
  code        text not null default '',
  full_name   text not null check (trim(full_name) <> ''),
  trade       text not null default '',
  phone       text not null default '',
  daily_wage  numeric(10,2) not null check (daily_wage >= 0),
  active      boolean not null default true,
  notes       text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.labourers enable row level security;
drop policy if exists "labourers wages" on public.labourers;
create policy "labourers wages" on public.labourers for all to authenticated
  using (public.is_admin() or public.is_accountant())
  with check (public.is_admin() or public.is_accountant());
revoke all on public.labourers from anon;
grant select, insert, update, delete on public.labourers to authenticated;
grant all on public.labourers to service_role;

-- Names only, for supervisors (view runs as its owner, so it skips the wage policy)
create or replace view public.labourer_picklist as
  select id, code, full_name, trade, active from public.labourers where public.is_staff();
revoke all on public.labourer_picklist from anon;
grant select on public.labourer_picklist to authenticated;

-- ---------------------------------------------------------------- public holidays (Friday is always a rest day)
create table if not exists public.public_holidays (
  day   date primary key,
  name  text not null default ''
);
alter table public.public_holidays enable row level security;
drop policy if exists "holidays read" on public.public_holidays;
create policy "holidays read" on public.public_holidays for select to authenticated using (public.is_staff());
drop policy if exists "holidays write" on public.public_holidays;
create policy "holidays write" on public.public_holidays for all to authenticated
  using (public.is_admin() or public.is_accountant()) with check (public.is_admin() or public.is_accountant());
revoke all on public.public_holidays from anon;
grant select, insert, update, delete on public.public_holidays to authenticated;
grant all on public.public_holidays to service_role;

create or replace function public.is_rest_day(d date) returns boolean
language sql stable security definer set search_path = public as $$
  select extract(isodow from d) = 5 or exists (select 1 from public.public_holidays where day = d);
$$;
grant execute on function public.is_rest_day(date) to authenticated;

-- ---------------------------------------------------------------- time sheets
create table if not exists public.timesheets (
  id               uuid primary key default gen_random_uuid(),
  project_id       uuid not null references public.projects(id) on delete restrict,
  work_date        date not null,
  supervisor_id    uuid references public.profiles(id) on delete set null,
  supervisor_name  text not null default '',
  note             text not null default '',
  status           text not null default 'draft'
                   check (status in ('draft', 'submitted', 'admin_approved', 'approved', 'returned')),
  rest_day         boolean not null default false,
  labour_count     int not null default 0,
  total_basic_hours numeric(8,2) not null default 0,
  total_ot_hours   numeric(8,2) not null default 0,
  total_pay        numeric(12,2) not null default 0,
  submitted_at     timestamptz,
  admin_by         uuid references public.profiles(id) on delete set null,
  admin_by_name    text not null default '',
  admin_at         timestamptz,
  admin_note       text not null default '',
  acc_by           uuid references public.profiles(id) on delete set null,
  acc_by_name      text not null default '',
  acc_at           timestamptz,
  acc_note         text not null default '',
  returned_by_name text not null default '',
  returned_at      timestamptz,
  return_note      text not null default '',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create unique index if not exists timesheets_one_per_site_day on public.timesheets (project_id, work_date, supervisor_id);
create index if not exists timesheets_date_idx on public.timesheets (work_date desc);

create table if not exists public.timesheet_lines (
  id             uuid primary key default gen_random_uuid(),
  timesheet_id   uuid not null references public.timesheets(id) on delete cascade,
  work_date      date not null,
  labourer_id    uuid not null references public.labourers(id) on delete restrict,
  labourer_name  text not null default '',
  labourer_code  text not null default '',
  trade          text not null default '',
  attendance     text not null default 'present' check (attendance in ('present', 'absent', 'leave')),
  time_in        time,
  time_out       time,
  break_minutes  int not null default 0 check (break_minutes between 0 and 600),
  remarks        text not null default '',
  worked_hours   numeric(6,2) not null default 0,
  basic_hours    numeric(6,2) not null default 0,
  ot_hours       numeric(6,2) not null default 0,     -- paid x1.25
  ot15_hours     numeric(6,2) not null default 0,     -- paid x1.5 (night OT, or every hour on a rest day)
  daily_wage     numeric(10,2) not null default 0,
  hourly_rate    numeric(10,4) not null default 0,
  basic_pay      numeric(10,2) not null default 0,
  ot_pay         numeric(10,2) not null default 0,
  total_pay      numeric(10,2) not null default 0,
  position       int not null default 0
);
create unique index if not exists timesheet_lines_one_per_day on public.timesheet_lines (labourer_id, work_date);
create index if not exists timesheet_lines_sheet_idx on public.timesheet_lines (timesheet_id);

alter table public.timesheets enable row level security;
alter table public.timesheet_lines enable row level security;
drop policy if exists "timesheets read" on public.timesheets;
create policy "timesheets read" on public.timesheets for select to authenticated
  using (supervisor_id = auth.uid() or public.is_admin() or public.is_accountant());
drop policy if exists "timesheet lines read" on public.timesheet_lines;
create policy "timesheet lines read" on public.timesheet_lines for select to authenticated
  using (public.is_admin() or public.is_accountant());       -- with wages; supervisors use timesheet_line_hours
revoke all on public.timesheets, public.timesheet_lines from anon;
revoke insert, update, delete on public.timesheets, public.timesheet_lines from authenticated;
grant select on public.timesheets, public.timesheet_lines to authenticated;
grant all on public.timesheets, public.timesheet_lines to service_role;

-- Hours without wages, for the supervisor of the sheet (and admins/accountants)
create or replace view public.timesheet_line_hours as
  select l.id, l.timesheet_id, l.work_date, l.labourer_id, l.labourer_name, l.labourer_code, l.trade, l.attendance,
         l.time_in, l.time_out, l.break_minutes, l.remarks, l.worked_hours, l.basic_hours, l.ot_hours, l.ot15_hours, l.position
    from public.timesheet_lines l join public.timesheets t on t.id = l.timesheet_id
   where t.supervisor_id = auth.uid() or public.is_admin() or public.is_accountant();
revoke all on public.timesheet_line_hours from anon;
grant select on public.timesheet_line_hours to authenticated;

-- Hours and pay for one line (UAE: 8 basic hours, OT x1.25, night 10 pm-4 am and rest days x1.5)
create or replace function public.labour_pay(d date, t_in time, t_out time, brk int, wage numeric,
  out worked numeric, out basic numeric, out ot numeric, out ot15 numeric,
  out hourly numeric, out basic_pay numeric, out ot_pay numeric, out total numeric)
language plpgsql stable security definer set search_path = public as $$
declare s timestamp; e timestamp; ot_start timestamp; night numeric := 0; w numeric; k int; rest boolean := public.is_rest_day(d);
begin
  worked := 0.00; basic := 0.00; ot := 0.00; ot15 := 0.00; hourly := round(coalesce(wage, 0) / 8, 4);
  basic_pay := 0.00; ot_pay := 0.00; total := 0.00;
  if t_in is null or t_out is null then return; end if;
  s := d + t_in; e := d + t_out;
  if e <= s then e := e + interval '1 day'; end if;                      -- past midnight
  w := greatest(extract(epoch from (e - s)) / 3600.0 - coalesce(brk, 0) / 60.0, 0);
  worked := round(w, 2);
  if rest then
    ot15 := worked;
  else
    basic := least(worked, 8);
    ot := greatest(worked - 8, 0);
    if ot > 0 then                                                       -- OT = the last hours of the shift
      ot_start := e - make_interval(secs => (ot * 3600)::double precision);
      for k in -1..1 loop                                                -- night windows around the shift
        night := night + greatest(0, extract(epoch from (
          least(e, (d + k) + time '22:00' + interval '6 hours') - greatest(ot_start, (d + k) + time '22:00'))) / 3600.0);
      end loop;
      ot15 := round(least(night, ot), 2);
      ot := round(ot - ot15, 2);
    end if;
    basic := round(basic, 2);
  end if;
  worked := round(worked, 2); basic := round(basic, 2); ot := round(ot, 2); ot15 := round(ot15, 2);
  basic_pay := round(hourly * basic, 2);
  ot_pay := round(hourly * 1.25 * ot + hourly * 1.5 * ot15, 2);
  total := basic_pay + ot_pay;
end $$;
revoke all on function public.labour_pay(date, time, time, int, numeric) from public, anon;
grant execute on function public.labour_pay(date, time, time, int, numeric) to authenticated;

create or replace function public.ts_my_name() returns text
language sql stable security definer set search_path = public as $$
  select coalesce(nullif(full_name, ''), email, 'Someone') from public.profiles where id = auth.uid();
$$;
revoke all on function public.ts_my_name() from public, anon, authenticated;

create or replace function public.ts_label(t public.timesheets) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select name from public.projects where id = t.project_id), 'Site') || ' · ' || to_char(t.work_date, 'DD Mon')
         || ' · ' || t.labour_count || ' labour';
$$;
revoke all on function public.ts_label(public.timesheets) from public, anon, authenticated;

-- Save (and optionally submit) a sheet. p_lines: [{labourer_id, attendance, time_in, time_out, break_minutes, remarks}]
create or replace function public.timesheet_save(p_sheet uuid, p_project uuid, p_date date, p_note text, p_lines jsonb, p_submit boolean default false)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare t public.timesheets; me text := public.ts_my_name(); x jsonb; lb public.labourers; pay record; pos int := 0;
        other text; a record; ti time; tt time; att text;
begin
  if not public.is_staff() then raise exception 'Only staff can fill time sheets'; end if;
  if p_project is null or not exists (select 1 from public.projects where id = p_project) then raise exception 'Choose the site'; end if;
  if p_date is null then raise exception 'Choose the date'; end if;
  if p_date > (now() at time zone 'Asia/Dubai')::date then raise exception 'The date can''t be in the future'; end if;
  if jsonb_typeof(coalesce(p_lines, '[]'::jsonb)) <> 'array' then raise exception 'Bad lines'; end if;

  if p_sheet is null then
    if exists (select 1 from public.timesheets where project_id = p_project and work_date = p_date and supervisor_id = auth.uid()) then
      raise exception 'You already have a time sheet for this site and day: open it to change it';
    end if;
    insert into public.timesheets (project_id, work_date, supervisor_id, supervisor_name, note, rest_day)
    values (p_project, p_date, auth.uid(), me, coalesce(trim(p_note), ''), public.is_rest_day(p_date))
    returning * into t;
  else
    select * into t from public.timesheets where id = p_sheet for update;
    if not found then raise exception 'Time sheet not found'; end if;
    if t.status not in ('draft', 'returned') then raise exception 'This time sheet is already sent for approval'; end if;
    if t.supervisor_id is distinct from auth.uid() and not public.is_admin() then raise exception 'Only the supervisor who made this sheet can change it'; end if;
    update public.timesheets set project_id = p_project, work_date = p_date, note = coalesce(trim(p_note), ''),
           rest_day = public.is_rest_day(p_date), updated_at = now()
     where id = t.id returning * into t;
    delete from public.timesheet_lines where timesheet_id = t.id;
  end if;

  for x in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    select * into lb from public.labourers where id = (x->>'labourer_id')::uuid;
    if not found then raise exception 'Labourer not found'; end if;
    att := coalesce(nullif(x->>'attendance', ''), 'present');
    if att not in ('present', 'absent', 'leave') then raise exception 'Bad attendance for %', lb.full_name; end if;
    ti := nullif(x->>'time_in', '')::time; tt := nullif(x->>'time_out', '')::time;
    if att = 'present' and (ti is null or tt is null) then raise exception 'Enter time in and time out for %', lb.full_name; end if;
    if att <> 'present' then ti := null; tt := null; end if;
    select s.name into other from public.timesheet_lines l join public.timesheets s2 on s2.id = l.timesheet_id
      join public.projects s on s.id = s2.project_id where l.labourer_id = lb.id and l.work_date = p_date and l.timesheet_id <> t.id;
    if other is not null then raise exception '% is already on the % time sheet for this day', lb.full_name, other; end if;
    select * into pay from public.labour_pay(p_date, ti, tt, coalesce((x->>'break_minutes')::int, 0), lb.daily_wage);
    insert into public.timesheet_lines (timesheet_id, work_date, labourer_id, labourer_name, labourer_code, trade, attendance,
      time_in, time_out, break_minutes, remarks, worked_hours, basic_hours, ot_hours, ot15_hours, daily_wage, hourly_rate,
      basic_pay, ot_pay, total_pay, position)
    values (t.id, p_date, lb.id, lb.full_name, lb.code, lb.trade, att, ti, tt, coalesce((x->>'break_minutes')::int, 0),
      coalesce(trim(x->>'remarks'), ''), pay.worked, pay.basic, pay.ot, pay.ot15, lb.daily_wage, pay.hourly,
      pay.basic_pay, pay.ot_pay, pay.total, pos);
    pos := pos + 1;
  end loop;

  update public.timesheets s set
    labour_count = (select count(*) from public.timesheet_lines where timesheet_id = s.id and attendance = 'present'),
    total_basic_hours = coalesce((select sum(basic_hours) from public.timesheet_lines where timesheet_id = s.id), 0),
    total_ot_hours = coalesce((select sum(ot_hours + ot15_hours) from public.timesheet_lines where timesheet_id = s.id), 0),
    total_pay = coalesce((select sum(total_pay) from public.timesheet_lines where timesheet_id = s.id), 0)
   where s.id = t.id returning * into t;

  if p_submit then
    if pos = 0 then raise exception 'Add at least one labourer'; end if;
    update public.timesheets set status = 'submitted', submitted_at = now() where id = t.id returning * into t;
    for a in select id from public.profiles where role = 'admin' and id is distinct from auth.uid() loop
      perform public.notify_staff_one(a.id, 'timesheet', 'Time sheet to approve',
        public.ts_label(t) || ' · by ' || me, '/admin/labour?tab=approve');
    end loop;
  end if;
  return t.id;
end $$;

-- Approve or send back. Step follows the status: submitted -> admin; admin_approved -> accountant.
create or replace function public.timesheet_review(p_sheet uuid, p_approve boolean, p_note text default '')
returns void language plpgsql security definer set search_path = public, extensions as $$
declare t public.timesheets; me text := public.ts_my_name(); a record;
begin
  select * into t from public.timesheets where id = p_sheet for update;
  if not found then raise exception 'Time sheet not found'; end if;
  if not p_approve and coalesce(trim(p_note), '') = '' then raise exception 'Write why the sheet is sent back'; end if;
  if t.status = 'submitted' then
    if not public.is_admin() then raise exception 'The admin approves this step'; end if;
    if t.supervisor_id = auth.uid() and not public.is_super_admin() then raise exception 'Another admin approves your own time sheet'; end if;
  elsif t.status = 'admin_approved' then
    if not (public.is_accountant() or public.is_super_admin()) then raise exception 'The accountant approves this step'; end if;
  else
    raise exception 'This time sheet is not waiting for approval';
  end if;

  if not p_approve then
    update public.timesheets set status = 'returned', returned_by_name = me, returned_at = now(), return_note = trim(p_note),
           admin_by = null, admin_by_name = '', admin_at = null, admin_note = ''
     where id = t.id returning * into t;
    if t.supervisor_id is not null and t.supervisor_id <> auth.uid() then
      perform public.notify_staff_one(t.supervisor_id, 'timesheet', 'Time sheet sent back',
        public.ts_label(t) || ' · ' || me || ': ' || trim(p_note), '/admin/labour');
    end if;
  elsif t.status = 'submitted' then
    update public.timesheets set status = 'admin_approved', admin_by = auth.uid(), admin_by_name = me, admin_at = now(),
           admin_note = coalesce(trim(p_note), '') where id = t.id returning * into t;
    for a in select id from public.profiles where is_accountant and id is distinct from auth.uid() loop
      perform public.notify_staff_one(a.id, 'timesheet', 'Time sheet for wage check',
        public.ts_label(t) || ' · approved by ' || me, '/admin/labour?tab=approve');
    end loop;
  else
    update public.timesheets set status = 'approved', acc_by = auth.uid(), acc_by_name = me, acc_at = now(),
           acc_note = coalesce(trim(p_note), '') where id = t.id returning * into t;
    if t.supervisor_id is not null and t.supervisor_id <> auth.uid() then
      perform public.notify_staff_one(t.supervisor_id, 'timesheet', 'Time sheet approved', public.ts_label(t), '/admin/labour');
    end if;
  end if;
end $$;

-- Super admin: reopen an approved (or any) sheet back to draft; supervisor/admin: delete an unapproved sheet
create or replace function public.timesheet_reopen(p_sheet uuid, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare t public.timesheets;
begin
  if not public.is_super_admin() then raise exception 'Only the super admin can reopen a time sheet'; end if;
  if coalesce(trim(p_note), '') = '' then raise exception 'Write why the sheet is reopened'; end if;
  update public.timesheets set status = 'returned', returned_by_name = public.ts_my_name(), returned_at = now(), return_note = trim(p_note),
         admin_by = null, admin_by_name = '', admin_at = null, admin_note = '', acc_by = null, acc_by_name = '', acc_at = null, acc_note = ''
   where id = p_sheet returning * into t;
  if not found then raise exception 'Time sheet not found'; end if;
  if t.supervisor_id is not null and t.supervisor_id <> auth.uid() then
    perform public.notify_staff_one(t.supervisor_id, 'timesheet', 'Time sheet reopened', public.ts_label(t) || ' · ' || trim(p_note), '/admin/labour');
  end if;
end $$;

create or replace function public.timesheet_delete(p_sheet uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from public.timesheets
   where id = p_sheet and status in ('draft', 'returned', 'submitted')
     and (supervisor_id = auth.uid() and status <> 'submitted' or public.is_admin());
  if not found then raise exception 'Only an unapproved sheet can be deleted, by its supervisor or an admin'; end if;
end $$;

revoke all on function public.timesheet_save(uuid, uuid, date, text, jsonb, boolean) from public, anon;
revoke all on function public.timesheet_review(uuid, boolean, text) from public, anon;
revoke all on function public.timesheet_reopen(uuid, text) from public, anon;
revoke all on function public.timesheet_delete(uuid) from public, anon;
grant execute on function public.timesheet_save(uuid, uuid, date, text, jsonb, boolean) to authenticated;
grant execute on function public.timesheet_review(uuid, boolean, text) to authenticated;
grant execute on function public.timesheet_reopen(uuid, text) to authenticated;
grant execute on function public.timesheet_delete(uuid) to authenticated;

-- ---------------------------------------------------------------- staff attendance
create table if not exists public.hr_settings (
  id            int primary key default 1 check (id = 1),
  work_start    time not null default '08:00',
  grace_minutes int not null default 15 check (grace_minutes between 0 and 240),
  updated_at    timestamptz not null default now()
);
insert into public.hr_settings (id) values (1) on conflict do nothing;
alter table public.hr_settings enable row level security;
drop policy if exists "hr settings read" on public.hr_settings;
create policy "hr settings read" on public.hr_settings for select to authenticated using (public.is_staff());
drop policy if exists "hr settings write" on public.hr_settings;
create policy "hr settings write" on public.hr_settings for update to authenticated using (public.is_admin()) with check (public.is_admin());
revoke all on public.hr_settings from anon;
grant select, update on public.hr_settings to authenticated;
grant all on public.hr_settings to service_role;

create table if not exists public.staff_attendance (
  id             uuid primary key default gen_random_uuid(),
  staff_id       uuid not null references public.profiles(id) on delete cascade,
  staff_name     text not null default '',
  work_date      date not null,
  status         text not null default 'present' check (status in ('present', 'half_day', 'absent', 'leave', 'off')),
  project_id     uuid references public.projects(id) on delete set null,
  check_in_at    timestamptz,
  in_lat         double precision,
  in_lng         double precision,
  in_accuracy    double precision,
  check_out_at   timestamptz,
  out_lat        double precision,
  out_lng        double precision,
  out_accuracy   double precision,
  note           text not null default '',
  edited_by_name text not null default '',
  edited_at      timestamptz,
  edit_note      text not null default '',
  created_at     timestamptz not null default now(),
  unique (staff_id, work_date)
);
create index if not exists staff_attendance_date_idx on public.staff_attendance (work_date desc);
alter table public.staff_attendance enable row level security;
drop policy if exists "attendance read" on public.staff_attendance;
create policy "attendance read" on public.staff_attendance for select to authenticated
  using (staff_id = auth.uid() or public.is_admin() or public.is_accountant());
revoke all on public.staff_attendance from anon;
revoke insert, update, delete on public.staff_attendance from authenticated;
grant select on public.staff_attendance to authenticated;
grant all on public.staff_attendance to service_role;

create or replace function public.attendance_check_in(p_lat double precision, p_lng double precision, p_accuracy double precision, p_project uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare d date := (now() at time zone 'Asia/Dubai')::date; r public.staff_attendance;
begin
  if not public.is_staff() then raise exception 'Only staff mark attendance'; end if;
  select * into r from public.staff_attendance where staff_id = auth.uid() and work_date = d;
  if found and r.check_in_at is not null then raise exception 'You already checked in today'; end if;
  insert into public.staff_attendance (staff_id, staff_name, work_date, status, project_id, check_in_at, in_lat, in_lng, in_accuracy)
  values (auth.uid(), public.ts_my_name(), d, 'present', p_project, now(), p_lat, p_lng, p_accuracy)
  on conflict (staff_id, work_date) do update set status = 'present', project_id = excluded.project_id, check_in_at = now(),
     in_lat = p_lat, in_lng = p_lng, in_accuracy = p_accuracy
  returning * into r;
  return r.id;
end $$;

create or replace function public.attendance_check_out(p_lat double precision, p_lng double precision, p_accuracy double precision)
returns void language plpgsql security definer set search_path = public as $$
declare r public.staff_attendance;
begin
  -- the latest open check-in within the last 20 hours (covers night shifts)
  select * into r from public.staff_attendance
   where staff_id = auth.uid() and check_in_at is not null and check_out_at is null and check_in_at > now() - interval '20 hours'
   order by check_in_at desc limit 1 for update;
  if not found then raise exception 'Check in first'; end if;
  update public.staff_attendance set check_out_at = now(), out_lat = p_lat, out_lng = p_lng, out_accuracy = p_accuracy where id = r.id;
end $$;

-- Admin / accountant: mark or correct a day (times are Dubai clock times on that date; out before in = next day)
create or replace function public.attendance_set(p_staff uuid, p_date date, p_status text, p_in time, p_out time, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare nm text; tin timestamptz; tout timestamptz;
begin
  if not (public.is_admin() or public.is_accountant()) then raise exception 'Only an admin or the accountant can correct attendance'; end if;
  if coalesce(trim(p_note), '') = '' then raise exception 'Write a note for the correction'; end if;
  if p_status not in ('present', 'half_day', 'absent', 'leave', 'off') then raise exception 'Bad status'; end if;
  select coalesce(nullif(full_name, ''), email) into nm from public.profiles where id = p_staff and role in ('staff', 'admin');
  if nm is null then raise exception 'Staff member not found'; end if;
  if p_status in ('present', 'half_day') then
    tin := case when p_in is null then null else (p_date + p_in) at time zone 'Asia/Dubai' end;
    tout := case when p_out is null then null else (p_date + p_out) at time zone 'Asia/Dubai' end;
    if tin is not null and tout is not null and tout <= tin then tout := tout + interval '1 day'; end if;
  end if;
  insert into public.staff_attendance (staff_id, staff_name, work_date, status, check_in_at, check_out_at, edited_by_name, edited_at, edit_note)
  values (p_staff, nm, p_date, p_status, tin, tout, public.ts_my_name(), now(), trim(p_note))
  on conflict (staff_id, work_date) do update set status = excluded.status,
     check_in_at = case when p_status in ('present', 'half_day') then coalesce(tin, staff_attendance.check_in_at) end,
     check_out_at = case when p_status in ('present', 'half_day') then coalesce(tout, staff_attendance.check_out_at) end,
     edited_by_name = excluded.edited_by_name, edited_at = now(), edit_note = excluded.edit_note;
end $$;

revoke all on function public.attendance_check_in(double precision, double precision, double precision, uuid) from public, anon;
revoke all on function public.attendance_check_out(double precision, double precision, double precision) from public, anon;
revoke all on function public.attendance_set(uuid, date, text, time, time, text) from public, anon;
grant execute on function public.attendance_check_in(double precision, double precision, double precision, uuid) to authenticated;
grant execute on function public.attendance_check_out(double precision, double precision, double precision) to authenticated;
grant execute on function public.attendance_set(uuid, date, text, time, time, text) to authenticated;
