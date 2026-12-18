-- =====================================================================
-- DUBAI ONLY - D04: petty cash transfer between staff
--  Run on the Dubai database only, after D01-D03. Never run on Kerala.
--
--  * New entry type "transfer": staff member A hands petty cash to staff
--    member B. One entry moves the money: A's cash in hand goes down and
--    B's goes up at once.
--  * Any staff member can book a transfer from themselves to someone else.
--    The accountant can book one between any two people.
--  * The receiver gets a phone alert and sees the entry in their own list.
--    (If the accountant booked it, the sender gets an alert too.)
--  * The sender or the accountant can correct the amount, date or note, or
--    delete it. Nobody can change who gave or who received.
--  * Who sees what: each staff member sees only their own entries (and the
--    transfers they gave or received). Admins, the super admin and the
--    accountant see everyone's.
-- Safe to run again.
-- =====================================================================

alter table public.petty_cash add column if not exists to_staff_id uuid references public.profiles(id) on delete set null;
alter table public.petty_cash add column if not exists to_staff_name text not null default '';
create index if not exists petty_cash_to_staff_idx on public.petty_cash (to_staff_id, entry_date desc) where to_staff_id is not null;

alter table public.petty_cash drop constraint if exists petty_cash_kind_check;
alter table public.petty_cash add constraint petty_cash_kind_check
  check (kind in ('opening', 'given', 'returned', 'expense', 'transfer'));
alter table public.petty_cash drop constraint if exists petty_cash_transfer_to;
alter table public.petty_cash add constraint petty_cash_transfer_to
  check (kind <> 'transfer' or to_staff_name <> '');

create or replace function public.petty_cash_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); today date := (now() at time zone 'Asia/Dubai')::date;
begin
  new.updated_at := now();
  new.description := trim(coalesce(new.description, ''));
  new.no_bill_reason := nullif(trim(coalesce(new.no_bill_reason, '')), '');
  if new.bill_path is not null then new.no_bill_reason := null; end if;
  if new.kind <> 'expense' then new.category := null; new.bill_path := null; new.no_bill_reason := null; end if;
  if new.kind <> 'transfer' then new.to_staff_id := null; new.to_staff_name := ''; end if;
  if me is null then return new; end if;              -- server jobs

  if tg_op = 'INSERT' then
    new.created_by := me;
    if new.entry_date > today then raise exception 'The date cannot be in the future'; end if;
    if new.kind = 'expense' then
      if not public.is_staff() then raise exception 'Only staff can book petty cash expenses'; end if;
      new.staff_id := me;                              -- staff book their own expenses
      new.status := 'pending'; new.verified_by := null; new.verified_at := null; new.accountant_note := '';
    elsif new.kind = 'transfer' then
      if not public.is_staff() then raise exception 'Only staff can book a petty cash transfer'; end if;
      if not public.is_accountant() then new.staff_id := me; end if;   -- staff transfer their own cash
      if new.staff_id is null then raise exception 'Choose who gave the cash'; end if;
      if new.to_staff_id is null then raise exception 'Choose who received the cash'; end if;
      if new.to_staff_id = new.staff_id then raise exception 'The giver and the receiver must be different people'; end if;
      if not exists (select 1 from public.profiles where id = new.to_staff_id and role in ('staff', 'admin')) then
        raise exception 'The receiver must be a staff member';
      end if;
      select coalesce(nullif(full_name, ''), email, 'Staff') into new.to_staff_name from public.profiles where id = new.to_staff_id;
      new.status := 'verified'; new.verified_by := me; new.verified_at := now(); new.accountant_note := '';
    else
      if not public.is_accountant() then raise exception 'Only the accountant can record cash given, returned or an opening balance'; end if;
      if new.staff_id is null then raise exception 'Choose the staff member'; end if;
      new.status := 'verified'; new.verified_by := me; new.verified_at := now();
    end if;
    select coalesce(nullif(full_name, ''), email, 'Staff') into new.staff_name from public.profiles where id = new.staff_id;
    return new;
  end if;

  -- UPDATE
  if new.kind is distinct from old.kind or new.staff_id is distinct from old.staff_id or new.created_by is distinct from old.created_by
     or new.to_staff_id is distinct from old.to_staff_id then
    raise exception 'This entry''s type or people cannot change';
  end if;
  new.staff_name := old.staff_name; new.to_staff_name := old.to_staff_name;
  if new.entry_date > today then raise exception 'The date cannot be in the future'; end if;

  if old.kind = 'transfer' then
    if not (old.staff_id = me or public.is_accountant()) then
      raise exception 'Only the person who gave the cash or the accountant can change a transfer';
    end if;
    new.status := 'verified';
    return new;
  end if;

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

-- Who sees what: own entries, transfers you gave or received; accountant and admins see all
drop policy if exists "petty cash read" on public.petty_cash;
create policy "petty cash read" on public.petty_cash for select to authenticated
  using (staff_id = auth.uid() or to_staff_id = auth.uid() or public.is_accountant() or public.is_admin());
drop policy if exists "petty cash delete" on public.petty_cash;
create policy "petty cash delete" on public.petty_cash for delete to authenticated
  using ((kind = 'expense' and staff_id = auth.uid() and status <> 'verified')
         or (kind = 'transfer' and staff_id = auth.uid())
         or (kind <> 'expense' and public.is_accountant()));

-- Balances: a transfer counts out for the giver and in for the receiver
drop view if exists public.petty_cash_balances;
create view public.petty_cash_balances with (security_invoker = on) as
with moves as (
  select staff_id as person, staff_name as name, kind, status, amount, entry_date, 'out' as dir from public.petty_cash
  union all
  select to_staff_id, to_staff_name, kind, status, amount, entry_date, 'in' from public.petty_cash where kind = 'transfer'
)
select person as staff_id,
       max(name) as staff_name,
       coalesce(sum(amount) filter (where kind = 'opening'), 0)                              as opening,
       coalesce(sum(amount) filter (where kind = 'given'), 0)                                as given,
       coalesce(sum(amount) filter (where kind = 'returned'), 0)                             as returned,
       coalesce(sum(amount) filter (where kind = 'transfer' and dir = 'in'), 0)              as transfer_in,
       coalesce(sum(amount) filter (where kind = 'transfer' and dir = 'out'), 0)             as transfer_out,
       coalesce(sum(amount) filter (where kind = 'expense' and status = 'verified'), 0)      as spent_verified,
       coalesce(sum(amount) filter (where kind = 'expense' and status = 'pending'), 0)       as spent_pending,
       count(*) filter (where kind = 'expense' and status = 'pending')                       as pending_count,
       count(*) filter (where kind = 'expense' and status = 'rejected')                      as rejected_count,
       coalesce(sum(amount) filter (where kind in ('opening', 'given') or (kind = 'transfer' and dir = 'in')), 0)
         - coalesce(sum(amount) filter (where kind = 'returned' or (kind = 'transfer' and dir = 'out')), 0)
         - coalesce(sum(amount) filter (where kind = 'expense' and status <> 'rejected'), 0) as in_hand,
       max(entry_date) as last_entry
  from moves
 where person = auth.uid() or public.is_accountant() or public.is_admin()   -- staff see only their own line
 group by person;
grant select on public.petty_cash_balances to authenticated;

-- Alerts: add transfers (receiver always; giver too when the accountant booked it)
create or replace function public.petty_cash_alerts() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare who text;
begin
  if new.staff_id is null then return null; end if;
  select coalesce(nullif(full_name, ''), 'The accountant') into who from public.profiles where id = auth.uid();
  if tg_op = 'INSERT' and new.kind = 'transfer' then
    if new.to_staff_id is not null and new.to_staff_id is distinct from auth.uid() then
      perform public.notify_staff_one(new.to_staff_id, 'petty_cash',
        'Petty cash received: ' || public.inr_text(new.amount) || ' from ' || new.staff_name,
        to_char(new.entry_date, 'Dy DD Mon') || case when new.description <> '' then ' · ' || new.description else '' end
          || case when auth.uid() is distinct from new.staff_id then ' · booked by ' || coalesce(who, 'the accountant') else '' end,
        '/admin/petty-cash');
    end if;
    if new.staff_id is distinct from auth.uid() then
      perform public.notify_staff_one(new.staff_id, 'petty_cash',
        'Petty cash transferred: ' || public.inr_text(new.amount) || ' to ' || new.to_staff_name,
        to_char(new.entry_date, 'Dy DD Mon') || ' · booked by ' || coalesce(who, 'the accountant')
          || case when new.description <> '' then ' · ' || new.description else '' end,
        '/admin/petty-cash');
    end if;
  elsif tg_op = 'INSERT' and new.kind in ('opening', 'given', 'returned') and new.staff_id is distinct from auth.uid() then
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
