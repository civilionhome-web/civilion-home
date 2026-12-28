-- =====================================================================
-- Migration 52: stage-wise payments
--  * Each project gets its own list of payment stages (e.g. "Agreement 10%",
--    "Foundation 20%", "Roof slab 25%"), each with an amount.
--  * A bill can be linked to one payment stage. A stage paid in two or three
--    parts has two or three bills linked to it; the Bills tab shows for each
--    stage how much is billed, received and still left.
--  * Same access as bills: everyone on the project can see, staff can change.
-- Run once in Supabase -> SQL Editor, after migration 51. Safe to run again.
-- =====================================================================

create table if not exists public.payment_stages (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects(id) on delete cascade,
  position    int not null default 0,
  name        text not null,
  amount      numeric(14,2) not null default 0,
  percent     numeric(5,2),
  note        text not null default '',
  created_at  timestamptz not null default now()
);
create index if not exists payment_stages_project on public.payment_stages (project_id, position);

alter table public.payment_stages enable row level security;
drop policy if exists "view payment_stages" on public.payment_stages;
create policy "view payment_stages" on public.payment_stages
  for select to authenticated using (public.can_view_project(project_id));
drop policy if exists "staff write payment_stages" on public.payment_stages;
create policy "staff write payment_stages" on public.payment_stages
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
grant select, insert, update, delete on public.payment_stages to authenticated;

alter table public.bills add column if not exists payment_stage_id uuid
  references public.payment_stages(id) on delete set null;
create index if not exists bills_payment_stage on public.bills (payment_stage_id);
