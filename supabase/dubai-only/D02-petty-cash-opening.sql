-- =====================================================================
-- DUBAI ONLY - D02: Petty cash opening balance
--  Run on the Dubai database only, after D01. Never run on Kerala.
--
--  * New entry type "opening": the petty cash a staff member already holds
--    when the app starts being used (recorded by the accountant).
--  * Positive = the staff member holds cash; negative = the office owes the
--    staff member (they had spent their own money).
--  * One opening balance per staff member (the accountant can edit it).
--  * The staff member gets an alert, like for cash given.
-- Safe to run again.
-- =====================================================================

alter table public.petty_cash drop constraint if exists petty_cash_kind_check;
alter table public.petty_cash add constraint petty_cash_kind_check
  check (kind in ('opening', 'given', 'returned', 'expense'));

alter table public.petty_cash drop constraint if exists petty_cash_amount_check;
alter table public.petty_cash add constraint petty_cash_amount_check
  check (amount > 0 or (kind = 'opening' and amount <> 0));

create unique index if not exists petty_cash_one_opening on public.petty_cash (staff_id) where kind = 'opening';

-- The guard trigger already treats every non-expense entry as the accountant's
-- (only an accountant adds or changes it, status verified). Give a clear message
-- for a second opening balance.
create or replace function public.petty_cash_opening_once() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.kind = 'opening' and exists (select 1 from public.petty_cash
       where kind = 'opening' and staff_id = new.staff_id and id <> new.id) then
    raise exception 'This staff member already has an opening balance. Edit that one instead.';
  end if;
  return new;
end $$;
drop trigger if exists petty_cash_opening_once on public.petty_cash;
create trigger petty_cash_opening_once before insert on public.petty_cash
  for each row execute function public.petty_cash_opening_once();

-- Balances include the opening balance (new column, so the view is recreated)
drop view if exists public.petty_cash_balances;
create view public.petty_cash_balances with (security_invoker = on) as
select staff_id,
       max(staff_name) as staff_name,
       coalesce(sum(amount) filter (where kind = 'opening'), 0)                            as opening,
       coalesce(sum(amount) filter (where kind = 'given'), 0)                              as given,
       coalesce(sum(amount) filter (where kind = 'returned'), 0)                           as returned,
       coalesce(sum(amount) filter (where kind = 'expense' and status = 'verified'), 0)    as spent_verified,
       coalesce(sum(amount) filter (where kind = 'expense' and status = 'pending'), 0)     as spent_pending,
       count(*) filter (where kind = 'expense' and status = 'pending')                     as pending_count,
       count(*) filter (where kind = 'expense' and status = 'rejected')                    as rejected_count,
       coalesce(sum(amount) filter (where kind in ('opening', 'given')), 0)
         - coalesce(sum(amount) filter (where kind = 'returned'), 0)
         - coalesce(sum(amount) filter (where kind = 'expense' and status <> 'rejected'), 0) as in_hand,
       max(entry_date) as last_entry
  from public.petty_cash
 group by staff_id;
grant select on public.petty_cash_balances to authenticated;

-- Alerts: add the opening balance
create or replace function public.petty_cash_alerts() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare who text;
begin
  if new.staff_id is null then return null; end if;
  select coalesce(nullif(full_name, ''), 'The accountant') into who from public.profiles where id = auth.uid();
  if tg_op = 'INSERT' and new.kind in ('opening', 'given', 'returned') and new.staff_id is distinct from auth.uid() then
    perform public.notify_staff_one(new.staff_id, 'petty_cash',
      case new.kind
        when 'opening' then case when new.amount < 0 then 'Petty cash opening balance: office owes you ' || public.inr_text(-new.amount)
                                 else 'Petty cash opening balance: ' || public.inr_text(new.amount) end
        when 'given' then 'Petty cash given: ' || public.inr_text(new.amount)
        else 'Petty cash returned: ' || public.inr_text(new.amount) end,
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
