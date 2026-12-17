-- =====================================================================
-- DUBAI ONLY - D03: invite someone as Accountant
--  Run on the Dubai database only, after D01. Never run on Kerala.
--
--  The Team page's "Add a staff member" form can now choose Accountant.
--  The staff invite itself is the normal Staff invite (invite_staff); this
--  table remembers that the person should also be the accountant, and a
--  trigger ticks it when their profile is created at their first sign-in.
--  Kept apart from Kerala's invite_staff / new-user functions on purpose, so
--  later Kerala migrations can't undo it.
-- Safe to run again.
-- =====================================================================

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

-- When the invited person's profile is created, make them the accountant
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
