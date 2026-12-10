-- =====================================================================
-- Migration 35: custom lead stages
--  * Lead stages now live in a table, so admins can add their own
--    (e.g. "Drawing approval", "Token received"), rename, reorder or hide them.
--  * Each stage is one of three kinds: open (still being worked),
--    won or lost. Reminders, counts and the Won button go by the kind.
--  * The 7 standard stages are added first with the same keys, so every
--    existing lead keeps its stage.
--  * A stage that leads are using can't be deleted, only hidden.
-- Run once in Supabase -> SQL Editor, after migration 34. Safe to run again.
-- =====================================================================

create table if not exists public.lead_stages (
  key        text primary key check (key ~ '^[a-z0-9_]{1,40}$'),
  label      text not null check (length(trim(label)) between 1 and 40),
  kind       text not null default 'open' check (kind in ('open','won','lost')),
  position   int  not null default 100,
  hidden     boolean not null default false,
  created_at timestamptz not null default now()
);

insert into public.lead_stages (key, label, kind, position) values
  ('new', 'New', 'open', 10), ('contacted', 'Contacted', 'open', 20), ('site_visit', 'Site visit', 'open', 30),
  ('quotation', 'Quotation sent', 'open', 40), ('negotiation', 'Negotiation', 'open', 50),
  ('won', 'Won', 'won', 900), ('lost', 'Lost', 'lost', 910)
on conflict (key) do nothing;

alter table public.lead_stages enable row level security;
drop policy if exists "lead stages read" on public.lead_stages;
create policy "lead stages read" on public.lead_stages for select to authenticated using (public.is_staff());
drop policy if exists "lead stages admin" on public.lead_stages;
create policy "lead stages admin" on public.lead_stages for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- New stages get a key made from the label; keys never change, so renaming is safe
create or replace function public.lead_stages_fill() returns trigger
language plpgsql security definer set search_path = public as $$
declare base text; k text; i int := 1;
begin
  new.label := trim(new.label);
  if tg_op = 'INSERT' then
    if new.key is null or new.key = '' then
      base := left(trim(both '_' from regexp_replace(lower(new.label), '[^a-z0-9]+', '_', 'g')), 32);
      if base = '' then base := 'stage'; end if;
      k := base;
      while exists (select 1 from public.lead_stages where key = k) loop i := i + 1; k := base || '_' || i; end loop;
      new.key := k;
    end if;
  else
    new.key := old.key;
  end if;
  return new;
end;
$$;
drop trigger if exists lead_stages_fill on public.lead_stages;
create trigger lead_stages_fill before insert or update on public.lead_stages
  for each row execute function public.lead_stages_fill();

-- Keep at least one stage of each kind visible, and never delete a stage in use
create or replace function public.lead_stages_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare k text := coalesce(old.kind, new.kind);
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.leads where stage = old.key) then
      raise exception 'Leads are using the stage "%". Hide it instead of deleting it.', old.label;
    end if;
  end if;
  if not exists (select 1 from public.lead_stages where kind = k and not hidden) then
    raise exception 'Keep at least one visible % stage.', k;
  end if;
  return null;
end;
$$;
drop trigger if exists lead_stages_guard on public.lead_stages;
create constraint trigger lead_stages_guard after update or delete on public.lead_stages
  deferrable initially deferred for each row execute function public.lead_stages_guard();

-- Leads now point at the stages table instead of a fixed list
alter table public.leads drop constraint if exists leads_stage_check;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'leads_stage_fkey') then
    alter table public.leads add constraint leads_stage_fkey foreign key (stage) references public.lead_stages(key) on update cascade;
  end if;
end $$;

create or replace function public.lead_stage_kind(s text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select kind from public.lead_stages where key = s), 'open');
$$;

create or replace function public.lead_stage_label(s text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select label from public.lead_stages where key = s), s);
$$;

-- Lost reason only kept for lost-type stages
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
  if public.lead_stage_kind(new.stage) <> 'lost' then new.lost_reason := ''; end if;
  new.name := trim(new.name);
  new.updated_at := now();
  return new;
end;
$$;

-- History line keeps the reason for any lost-type stage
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
              || case when public.lead_stage_kind(new.stage) = 'lost' and new.lost_reason <> '' then ': ' || new.lost_reason else '' end);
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

-- Morning follow-up alert: only leads in open-type stages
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
      join public.lead_stages st on st.key = l.stage and st.kind = 'open'
     where l.next_follow_up is not null and l.next_follow_up <= today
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

drop index if exists public.leads_follow_idx;
create index if not exists leads_follow_idx on public.leads (next_follow_up);
