-- =====================================================================
-- DUBAI ONLY - D01: Petty cash
--  Run on the Dubai database (Civilion Dubai, cftufactfvocbxxqatbl) only.
--  Never run on Kerala. Written for Dubai time (Asia/Dubai); do not pass
--  it through make-company-sql.mjs.
--
--  * "Accountant" tick on a staff member (Team page, admins only).
--  * The accountant records cash handed to a staff member ("given") and
--    cash a staff member hands back ("returned").
--  * Staff book each expense against their cash: date, amount, site (or
--    office / general), category, details, and a bill photo. With no bill,
--    a reason is required and the accountant decides.
--  * The accountant verifies or sends back each expense. Nobody verifies
--    their own expense: an accountant's own expenses are verified by another
--    accountant or the super admin.
--  * Balance in hand = given - returned - expenses (pending + verified).
--  * Alerts (bell + push, no email): cash given, expense sent back, and a
--    7 pm Dubai reminder to accountants listing expenses still to verify.
-- Safe to run again.
-- =====================================================================

alter table public.profiles add column if not exists is_accountant boolean not null default false;

-- Only admins may change who is an accountant; clients are never accountants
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

-- ---------------------------------------------------------------------
create table if not exists public.petty_cash (
  id              uuid primary key default gen_random_uuid(),
  staff_id        uuid references public.profiles(id) on delete set null,
  staff_name      text not null default '',
  kind            text not null check (kind in ('given', 'returned', 'expense')),
  entry_date      date not null default ((now() at time zone 'Asia/Dubai')::date),
  amount          numeric(12,2) not null check (amount > 0),
  project_id      uuid references public.projects(id) on delete set null,
  category        text check (category in ('material', 'transport', 'fuel', 'food', 'labour', 'tools', 'office', 'other')),
  description     text not null default '',
  bill_path       text,
  no_bill_reason  text,
  status          text not null default 'pending' check (status in ('pending', 'verified', 'rejected')),
  accountant_note text not null default '',
  created_by      uuid references public.profiles(id) on delete set null,
  verified_by     uuid references public.profiles(id) on delete set null,
  verified_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint petty_cash_bill check (kind <> 'expense' or bill_path is not null or coalesce(trim(no_bill_reason), '') <> ''),
  constraint petty_cash_category check (kind <> 'expense' or category is not null)
);
create index if not exists petty_cash_staff_idx on public.petty_cash (staff_id, entry_date desc);
create index if not exists petty_cash_pending_idx on public.petty_cash (status) where status = 'pending';

-- Who may verify this entry: an accountant (not their own), or the super admin
create or replace function public.can_verify_petty_cash(p_staff uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select (public.is_accountant() or public.is_super_admin()) and p_staff is distinct from auth.uid();
$$;
grant execute on function public.can_verify_petty_cash(uuid) to authenticated;

create or replace function public.petty_cash_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); today date := (now() at time zone 'Asia/Dubai')::date;
begin
  new.updated_at := now();
  new.description := trim(coalesce(new.description, ''));
  new.no_bill_reason := nullif(trim(coalesce(new.no_bill_reason, '')), '');
  if new.bill_path is not null then new.no_bill_reason := null; end if;
  if new.kind <> 'expense' then new.category := null; new.bill_path := null; new.no_bill_reason := null; end if;
  if me is null then return new; end if;              -- server jobs

  if tg_op = 'INSERT' then
    new.created_by := me;
    if new.entry_date > today then raise exception 'The date cannot be in the future'; end if;
    if new.kind = 'expense' then
      if not public.is_staff() then raise exception 'Only staff can book petty cash expenses'; end if;
      new.staff_id := me;                              -- staff book their own expenses
      new.status := 'pending'; new.verified_by := null; new.verified_at := null; new.accountant_note := '';
    else
      if not public.is_accountant() then raise exception 'Only the accountant can record cash given or returned'; end if;
      if new.staff_id is null then raise exception 'Choose the staff member'; end if;
      new.status := 'verified'; new.verified_by := me; new.verified_at := now();
    end if;
    select coalesce(nullif(full_name, ''), email, 'Staff') into new.staff_name from public.profiles where id = new.staff_id;
    return new;
  end if;

  -- UPDATE
  if new.kind is distinct from old.kind or new.staff_id is distinct from old.staff_id or new.created_by is distinct from old.created_by then
    raise exception 'This entry''s type or person cannot change';
  end if;
  new.staff_name := old.staff_name;
  if new.entry_date > today then raise exception 'The date cannot be in the future'; end if;

  if old.kind <> 'expense' then
    if not public.is_accountant() then raise exception 'Only the accountant can change this entry'; end if;
    new.status := 'verified';
    return new;
  end if;

  if new.status is distinct from old.status then
    -- verifying / sending back / reopening: only a verifier
    if not public.can_verify_petty_cash(old.staff_id) then
      if old.staff_id = me and old.status = 'rejected' and new.status = 'pending' then
        null;                                          -- owner re-sending after fixing
      else
        raise exception 'Only the accountant can verify petty cash (not their own expenses)';
      end if;
    end if;
    if new.status = 'rejected' and trim(coalesce(new.accountant_note, '')) = '' then
      raise exception 'Write why it is sent back';
    end if;
    if new.status = 'pending' then new.verified_by := null; new.verified_at := null;
    else new.verified_by := me; new.verified_at := now(); end if;
    return new;
  end if;

  -- same status: the owner edits the details (not once verified)
  if old.staff_id = me then
    if old.status = 'verified' then raise exception 'A verified expense can no longer be changed'; end if;
    if old.status = 'rejected' then                      -- fixed after being sent back: goes back for verification
      new.status := 'pending'; new.verified_by := null; new.verified_at := null;
    end if;
    new.accountant_note := old.accountant_note;
    return new;
  end if;
  if public.can_verify_petty_cash(old.staff_id) then
    -- accountant may only change the note on someone else's expense
    new.entry_date := old.entry_date; new.amount := old.amount; new.project_id := old.project_id;
    new.category := old.category; new.description := old.description;
    new.bill_path := old.bill_path; new.no_bill_reason := old.no_bill_reason;
    return new;
  end if;
  raise exception 'You cannot change this entry';
end $$;
drop trigger if exists petty_cash_guard on public.petty_cash;
create trigger petty_cash_guard before insert or update on public.petty_cash
  for each row execute function public.petty_cash_guard();

alter table public.petty_cash enable row level security;
grant select, insert, update, delete on public.petty_cash to authenticated;
drop policy if exists "petty cash read" on public.petty_cash;
create policy "petty cash read" on public.petty_cash for select to authenticated
  using (staff_id = auth.uid() or public.is_accountant() or public.is_admin());
drop policy if exists "petty cash add" on public.petty_cash;
create policy "petty cash add" on public.petty_cash for insert to authenticated
  with check (public.is_staff());
drop policy if exists "petty cash change" on public.petty_cash;
create policy "petty cash change" on public.petty_cash for update to authenticated
  using (staff_id = auth.uid() or public.is_accountant() or public.is_super_admin());
drop policy if exists "petty cash delete" on public.petty_cash;
create policy "petty cash delete" on public.petty_cash for delete to authenticated
  using ((kind = 'expense' and staff_id = auth.uid() and status <> 'verified')
         or (kind <> 'expense' and public.is_accountant()));

-- Balance per staff member (what each viewer may see, through the table's rules)
create or replace view public.petty_cash_balances with (security_invoker = on) as
select staff_id,
       max(staff_name) as staff_name,
       coalesce(sum(amount) filter (where kind = 'given'), 0)                              as given,
       coalesce(sum(amount) filter (where kind = 'returned'), 0)                           as returned,
       coalesce(sum(amount) filter (where kind = 'expense' and status = 'verified'), 0)    as spent_verified,
       coalesce(sum(amount) filter (where kind = 'expense' and status = 'pending'), 0)     as spent_pending,
       count(*) filter (where kind = 'expense' and status = 'pending')                     as pending_count,
       count(*) filter (where kind = 'expense' and status = 'rejected')                    as rejected_count,
       coalesce(sum(amount) filter (where kind = 'given'), 0)
         - coalesce(sum(amount) filter (where kind = 'returned'), 0)
         - coalesce(sum(amount) filter (where kind = 'expense' and status <> 'rejected'), 0) as in_hand,
       max(entry_date) as last_entry
  from public.petty_cash
 group by staff_id;
grant select on public.petty_cash_balances to authenticated;

-- ---------------------------------------------------------------------
-- Alerts: cash given / returned, expense sent back
create or replace function public.petty_cash_alerts() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare who text;
begin
  if new.staff_id is null then return null; end if;
  select coalesce(nullif(full_name, ''), 'The accountant') into who from public.profiles where id = auth.uid();
  if tg_op = 'INSERT' and new.kind in ('given', 'returned') and new.staff_id is distinct from auth.uid() then
    perform public.notify_staff_one(new.staff_id, 'petty_cash',
      case when new.kind = 'given' then 'Petty cash given: ' else 'Petty cash returned: ' end || public.inr_text(new.amount),
      coalesce(who, 'The accountant') || ' · ' || to_char(new.entry_date, 'Dy DD Mon')
        || case when new.description <> '' then ' · ' || new.description else '' end,
      '/admin/petty-cash');
  elsif tg_op = 'UPDATE' and new.kind = 'expense' and new.status = 'rejected' and old.status is distinct from 'rejected'
        and new.staff_id is distinct from auth.uid() then
    perform public.notify_staff_one(new.staff_id, 'petty_cash',
      'Petty cash sent back: ' || public.inr_text(new.amount),
      coalesce(who, 'The accountant') || ': ' || new.accountant_note
        || ' · ' || to_char(new.entry_date, 'Dy DD Mon') || case when new.description <> '' then ' · ' || new.description else '' end,
      '/admin/petty-cash');
  end if;
  return null;
end $$;
drop trigger if exists petty_cash_alerts on public.petty_cash;
create trigger petty_cash_alerts after insert or update on public.petty_cash
  for each row execute function public.petty_cash_alerts();

-- 7 pm Dubai: each accountant gets one alert for the expenses still to verify
create or replace function public.petty_cash_reminder() returns integer
language plpgsql security definer set search_path = public, extensions as $$
declare a record; n int; total numeric; people text; sent int := 0;
begin
  for a in select id from public.profiles where is_accountant and role in ('staff', 'admin') loop
    select count(*), coalesce(sum(amount), 0) into n, total
      from public.petty_cash where kind = 'expense' and status = 'pending' and staff_id is distinct from a.id;
    if n = 0 then continue; end if;
    select string_agg(nm || ' ' || c, ', ' order by c desc, nm) into people from (
      select coalesce(nullif(staff_name, ''), 'Staff') nm, count(*) c from public.petty_cash
       where kind = 'expense' and status = 'pending' and staff_id is distinct from a.id group by 1) x;
    perform public.notify_staff_one(a.id, 'petty_cash',
      'Petty cash to verify: ' || n || case when n = 1 then ' expense' else ' expenses' end || ' · ' || public.inr_text(total),
      people, '/admin/petty-cash?tab=verify');
    sent := sent + 1;
  end loop;
  -- an accountant's own expenses: the super admin verifies them
  for a in select id from public.profiles where role = 'admin' and is_super and not is_accountant loop
    select count(*), coalesce(sum(c.amount), 0) into n, total
      from public.petty_cash c join public.profiles p on p.id = c.staff_id
     where c.kind = 'expense' and c.status = 'pending' and p.is_accountant and c.staff_id <> a.id;
    if n = 0 then continue; end if;
    perform public.notify_staff_one(a.id, 'petty_cash',
      'Accountant''s petty cash to verify: ' || n || case when n = 1 then ' expense' else ' expenses' end || ' · ' || public.inr_text(total),
      'Only you can verify the accountant''s own expenses.', '/admin/petty-cash?tab=verify');
    sent := sent + 1;
  end loop;
  return sent;
end $$;
revoke all on function public.petty_cash_reminder() from public, anon, authenticated;

do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'petty-cash-reminder';
  perform cron.schedule('petty-cash-reminder', '0 15 * * *', 'select public.petty_cash_reminder()');   -- 7:00 pm UAE
end $$;
