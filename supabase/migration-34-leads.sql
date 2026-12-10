-- =====================================================================
-- Migration 34: leads tracker
--  * Staff add and update leads (enquiries before a project exists).
--  * Staff see the leads they added or that are assigned to them;
--    admins (and the super admin) see, edit, assign and delete every lead.
--  * Stages: new -> contacted -> site_visit -> quotation -> negotiation -> won / lost
--  * Every stage change, reassignment and note is kept in lead_notes.
--  * Each morning at 9 am the assigned person (or whoever added it) gets
--    one alert listing the leads due for follow-up today or overdue.
-- Run once in Supabase -> SQL Editor, after migration 33. Safe to run again.
-- Nothing here changes existing tables or data.
-- =====================================================================

create table if not exists public.leads (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  created_by     uuid references public.profiles(id) on delete set null,
  assigned_to    uuid references public.profiles(id) on delete set null,
  name           text not null check (length(trim(name)) > 0),
  phone          text not null default '',
  email          text not null default '',
  source         text not null default 'other'
                   check (source in ('instagram','facebook','influencer','referral','walk_in','website','whatsapp','phone','other')),
  project_type   text not null default 'house'
                   check (project_type in ('house','villa','farm_house','resort','commercial','renovation','fit_out','manpower','other')),
  location       text not null default '',
  plot_size      text not null default '',
  budget         numeric check (budget is null or budget >= 0),
  stage          text not null default 'new'
                   check (stage in ('new','contacted','site_visit','quotation','negotiation','won','lost')),
  next_follow_up date,
  lost_reason    text not null default '',
  notes          text not null default ''
);
create index if not exists leads_stage_idx on public.leads (stage);
create index if not exists leads_assigned_idx on public.leads (assigned_to);
create index if not exists leads_follow_idx on public.leads (next_follow_up) where stage not in ('won','lost');

create table if not exists public.lead_notes (
  id          uuid primary key default gen_random_uuid(),
  lead_id     uuid not null references public.leads(id) on delete cascade,
  created_at  timestamptz not null default now(),
  author_id   uuid references public.profiles(id) on delete set null,
  author_name text not null default '',
  kind        text not null default 'note' check (kind in ('note','stage','assign','created')),
  body        text not null check (length(trim(body)) > 0)
);
create index if not exists lead_notes_lead_idx on public.lead_notes (lead_id, created_at);

-- Who may see a lead: admins, whoever added it, whoever it is assigned to
create or replace function public.can_see_lead(l public.leads) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or (public.is_staff() and (l.created_by = auth.uid() or l.assigned_to = auth.uid()));
$$;
grant execute on function public.can_see_lead(public.leads) to authenticated;

alter table public.leads enable row level security;
alter table public.lead_notes enable row level security;

drop policy if exists "leads read" on public.leads;
create policy "leads read" on public.leads for select to authenticated using (public.can_see_lead(leads));
drop policy if exists "leads add" on public.leads;
create policy "leads add" on public.leads for insert to authenticated with check (public.is_staff());
drop policy if exists "leads edit" on public.leads;
create policy "leads edit" on public.leads for update to authenticated
  using (public.can_see_lead(leads)) with check (public.is_staff());
drop policy if exists "leads delete" on public.leads;
create policy "leads delete" on public.leads for delete to authenticated using (public.is_admin());

drop policy if exists "lead notes read" on public.lead_notes;
create policy "lead notes read" on public.lead_notes for select to authenticated
  using (exists (select 1 from public.leads l where l.id = lead_id and public.can_see_lead(l)));
drop policy if exists "lead notes add" on public.lead_notes;
create policy "lead notes add" on public.lead_notes for insert to authenticated
  with check (exists (select 1 from public.leads l where l.id = lead_id and public.can_see_lead(l)));
-- notes are a history: nobody edits or deletes them (they go when the lead is deleted)

-- Who added it is always the signed-in person; only admins may hand a lead to someone else;
-- staff adding a lead get it assigned to themselves unless an admin says otherwise.
create or replace function public.leads_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      new.created_by := auth.uid();
      -- staff always own the leads they add; an admin may assign anyone (or keep it)
      if not public.is_admin() or new.assigned_to is null then new.assigned_to := auth.uid(); end if;
    end if;
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    if new.assigned_to is distinct from old.assigned_to and auth.uid() is not null and not public.is_admin() then
      new.assigned_to := old.assigned_to;
    end if;
  end if;
  if new.stage <> 'lost' then new.lost_reason := ''; end if;
  new.name := trim(new.name);
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists leads_guard on public.leads;
create trigger leads_guard before insert or update on public.leads
  for each row execute function public.leads_guard();

-- Note author always comes from the signed-in person
create or replace function public.lead_notes_fill() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.author_id := auth.uid();
    new.author_name := coalesce((select full_name from public.profiles where id = auth.uid()), '');
    if current_setting('civ.lead_auto', true) is distinct from '1' then new.kind := 'note'; end if;
  end if;
  new.created_at := now();
  return new;
end;
$$;
drop trigger if exists lead_notes_fill on public.lead_notes;
create trigger lead_notes_fill before insert on public.lead_notes
  for each row execute function public.lead_notes_fill();

create or replace function public.lead_stage_label(s text) returns text
language sql immutable as $$
  select case s when 'new' then 'New' when 'contacted' then 'Contacted' when 'site_visit' then 'Site visit'
    when 'quotation' then 'Quotation sent' when 'negotiation' then 'Negotiation' when 'won' then 'Won'
    when 'lost' then 'Lost' else s end;
$$;

-- History lines for adding, stage changes and reassignment; alert the new owner
create or replace function public.leads_history() returns trigger
language plpgsql security definer set search_path = public as $$
declare who text;
begin
  perform set_config('civ.lead_auto', '1', true);
  if tg_op = 'INSERT' then
    insert into public.lead_notes (lead_id, kind, body) values (new.id, 'created', 'Lead added (' || public.lead_stage_label(new.stage) || ')');
  else
    if new.stage is distinct from old.stage then
      insert into public.lead_notes (lead_id, kind, body)
      values (new.id, 'stage', public.lead_stage_label(old.stage) || ' → ' || public.lead_stage_label(new.stage)
              || case when new.stage = 'lost' and new.lost_reason <> '' then ': ' || new.lost_reason else '' end);
    end if;
    if new.assigned_to is distinct from old.assigned_to then
      select full_name into who from public.profiles where id = new.assigned_to;
      insert into public.lead_notes (lead_id, kind, body) values (new.id, 'assign', 'Assigned to ' || coalesce(nullif(who, ''), 'nobody'));
    end if;
  end if;
  perform set_config('civ.lead_auto', '', true);
  if new.assigned_to is not null and new.assigned_to is distinct from auth.uid()
     and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to) then
    begin
      perform public.notify_staff(new.assigned_to, 'lead', 'New lead for you: ' || new.name,
        public.lead_stage_label(new.stage) || coalesce(' · ' || nullif(new.location, ''), '') || coalesce(' · ' || nullif(new.phone, ''), ''),
        '/admin/leads/' || new.id);
    exception when others then null;   -- an alert must never block saving the lead
    end;
  end if;
  return null;
end;
$$;
drop trigger if exists leads_history on public.leads;
create trigger leads_history after insert or update on public.leads
  for each row execute function public.leads_history();

-- Morning follow-up alert: one per person, listing today's and overdue follow-ups
create or replace function public.lead_followup_reminder() returns int
language plpgsql security definer set search_path = public as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  s record; n int := 0;
begin
  for s in
    select coalesce(l.assigned_to, l.created_by) as user_id,
           count(*) as cnt,
           count(*) filter (where l.next_follow_up < today) as late,
           string_agg(l.name, ', ' order by l.next_follow_up, l.name) as names
      from public.leads l
     where l.stage not in ('won','lost') and l.next_follow_up is not null and l.next_follow_up <= today
       and coalesce(l.assigned_to, l.created_by) is not null
     group by 1
  loop
    perform public.notify_staff(s.user_id, 'lead',
      'Follow up today: ' || s.cnt || case when s.cnt = 1 then ' lead' else ' leads' end
        || case when s.late > 0 then ' (' || s.late || ' overdue)' else '' end,
      left(s.names, 500), '/admin/leads?due=1');
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function public.lead_followup_reminder() from public, anon, authenticated;

-- 03:30 UTC = 9:00 am IST
do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'lead-followup-reminder';
end $$;
select cron.schedule('lead-followup-reminder', '30 3 * * *', 'select public.lead_followup_reminder()');
