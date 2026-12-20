-- =====================================================================
-- DUBAI ONLY - D05: petty cash delete requests (staff -> accountant -> super admin)
--  Run on the Dubai database only, after D01-D04. Never run on Kerala,
--  never pass through make-company-sql.mjs.
--
--  * Any petty cash entry (verified expense, cash given / returned, opening
--    balance, transfer) can be removed through an approval chain:
--      1. the staff member it belongs to (or either side of a transfer)
--         taps "Ask to delete" with a reason;
--      2. the accountant checks it and sends it to the super admin, or
--         declines it with a note (the accountant can also raise a request
--         himself when a staff member asks outside the app: it goes straight
--         to the super admin);
--      3. the super admin approves (the entry is removed and balances update
--         at once) or rejects.
--  * Nothing is lost: every request keeps a copy of the entry as it was, the
--    reason, who asked, who sent it on and who approved, with times. Approved
--    requests form the "Deleted" log.
--  * Alerts (bell + push, kind petty_cash) at every step.
--  * One open request per entry.
-- Safe to run again.
-- =====================================================================

create table if not exists public.petty_cash_delete_requests (
  id               uuid primary key default gen_random_uuid(),
  entry_id         uuid,                                   -- the petty_cash row (gone once approved)
  entry            jsonb not null,                         -- copy of the entry when asked (refreshed on approval)
  staff_id         uuid references public.profiles(id) on delete set null,   -- whose entry
  staff_name       text not null default '',
  to_staff_id      uuid references public.profiles(id) on delete set null,   -- receiver, for transfers
  status           text not null default 'requested'
                   check (status in ('requested', 'forwarded', 'declined', 'approved', 'rejected')),
  reason           text not null check (trim(reason) <> ''),
  requested_by     uuid references public.profiles(id) on delete set null,
  requested_by_name text not null default '',
  requested_at     timestamptz not null default now(),
  accountant_id    uuid references public.profiles(id) on delete set null,
  accountant_name  text not null default '',
  accountant_note  text not null default '',
  forwarded_at     timestamptz,
  decided_by       uuid references public.profiles(id) on delete set null,
  decided_by_name  text not null default '',
  decision_note    text not null default '',
  decided_at       timestamptz
);
create unique index if not exists petty_cash_delete_one_open
  on public.petty_cash_delete_requests (entry_id) where status in ('requested', 'forwarded');
create index if not exists petty_cash_delete_status_idx on public.petty_cash_delete_requests (status, requested_at desc);

alter table public.petty_cash_delete_requests enable row level security;
-- Read: the people on the entry, whoever asked, the accountant and admins. Changes only through the functions below.
drop policy if exists "petty cash delete requests read" on public.petty_cash_delete_requests;
create policy "petty cash delete requests read" on public.petty_cash_delete_requests for select to authenticated
  using (staff_id = auth.uid() or to_staff_id = auth.uid() or requested_by = auth.uid()
         or public.is_accountant() or public.is_admin());
revoke all on public.petty_cash_delete_requests from anon;
revoke insert, update, delete on public.petty_cash_delete_requests from authenticated;
grant select on public.petty_cash_delete_requests to authenticated;
grant all on public.petty_cash_delete_requests to service_role;

-- helpers --------------------------------------------------------------
create or replace function public.pc_my_name() returns text
language sql stable security definer set search_path = public as $$
  select coalesce(nullif(full_name, ''), email, 'Someone') from public.profiles where id = auth.uid();
$$;
revoke all on function public.pc_my_name() from public, anon, authenticated;

create or replace function public.pc_entry_text(e jsonb) returns text
language sql immutable set search_path = public as $$
  select case e->>'kind'
           when 'expense'  then 'expense ' || public.inr_text((e->>'amount')::numeric)
                                || case when coalesce(e->>'description', '') <> '' then ' (' || (e->>'description') || ')' else '' end
           when 'transfer' then 'transfer ' || public.inr_text((e->>'amount')::numeric) || ' to ' || coalesce(e->>'to_staff_name', '')
           when 'given'    then 'cash given ' || public.inr_text((e->>'amount')::numeric)
           when 'returned' then 'cash returned ' || public.inr_text((e->>'amount')::numeric)
           else 'opening balance ' || public.inr_text((e->>'amount')::numeric) end
         || ' · ' || coalesce(e->>'staff_name', '') || ' · ' || to_char((e->>'entry_date')::date, 'DD Mon');
$$;
revoke all on function public.pc_entry_text(jsonb) from public, anon;

-- 1. Ask to delete (staff on the entry, or the accountant on anyone's) ---
create or replace function public.petty_cash_request_delete(p_entry uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare r public.petty_cash; acc boolean := public.is_accountant(); req uuid; me text := public.pc_my_name(); a record;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Write why this entry should be deleted'; end if;
  select * into r from public.petty_cash where id = p_entry;
  if not found then raise exception 'Entry not found'; end if;
  if not (acc or coalesce(r.staff_id = auth.uid(), false) or coalesce(r.to_staff_id = auth.uid(), false)) then
    raise exception 'You can ask to delete only your own petty cash entries';
  end if;
  if exists (select 1 from public.petty_cash_delete_requests where entry_id = p_entry and status in ('requested', 'forwarded')) then
    raise exception 'A delete request for this entry is already open';
  end if;
  insert into public.petty_cash_delete_requests
    (entry_id, entry, staff_id, staff_name, to_staff_id, status, reason, requested_by, requested_by_name,
     accountant_id, accountant_name, forwarded_at)
  values (r.id, to_jsonb(r), r.staff_id, r.staff_name, r.to_staff_id,
          case when acc then 'forwarded' else 'requested' end, trim(p_reason), auth.uid(), me,
          case when acc then auth.uid() end, case when acc then me else '' end, case when acc then now() end)
  returning id into req;

  if acc then      -- straight to the super admin(s)
    for a in select id from public.profiles where role = 'admin' and is_super and id is distinct from auth.uid() loop
      perform public.notify_staff_one(a.id, 'petty_cash', 'Approve petty cash delete?',
        me || ' asks to delete ' || public.pc_entry_text(to_jsonb(r)) || ' · ' || trim(p_reason), '/admin/petty-cash?tab=deletes');
    end loop;
  else             -- to the accountant(s)
    for a in select id from public.profiles where is_accountant and role in ('staff', 'admin') and id is distinct from auth.uid() loop
      perform public.notify_staff_one(a.id, 'petty_cash', 'Petty cash delete request from ' || me,
        public.pc_entry_text(to_jsonb(r)) || ' · ' || trim(p_reason), '/admin/petty-cash?tab=deletes');
    end loop;
  end if;
  return req;
end $$;

-- 2. Accountant: send on to the super admin, or decline ------------------
create or replace function public.petty_cash_delete_check(p_request uuid, p_forward boolean, p_note text default '')
returns void language plpgsql security definer set search_path = public, extensions as $$
declare q public.petty_cash_delete_requests; me text := public.pc_my_name(); a record; who uuid;
begin
  if not public.is_accountant() then raise exception 'Only the accountant can check delete requests'; end if;
  select * into q from public.petty_cash_delete_requests where id = p_request for update;
  if not found or q.status <> 'requested' then raise exception 'This request is no longer waiting for the accountant'; end if;
  if not p_forward and coalesce(trim(p_note), '') = '' then raise exception 'Write why the request is declined'; end if;
  update public.petty_cash_delete_requests
     set status = case when p_forward then 'forwarded' else 'declined' end,
         accountant_id = auth.uid(), accountant_name = me, accountant_note = coalesce(trim(p_note), ''),
         forwarded_at = case when p_forward then now() end,
         decided_at = case when p_forward then null else now() end
   where id = p_request;
  if p_forward then
    for a in select id from public.profiles where role = 'admin' and is_super and id is distinct from auth.uid() loop
      perform public.notify_staff_one(a.id, 'petty_cash', 'Approve petty cash delete?',
        q.requested_by_name || ' asks to delete ' || public.pc_entry_text(q.entry) || ' · ' || q.reason
          || ' · checked by ' || me || case when coalesce(trim(p_note), '') <> '' then ': ' || trim(p_note) else '' end,
        '/admin/petty-cash?tab=deletes');
    end loop;
  else
    who := q.requested_by;
    if who is not null and who is distinct from auth.uid() then
      perform public.notify_staff_one(who, 'petty_cash', 'Delete request declined',
        me || ': ' || trim(p_note) || ' · ' || public.pc_entry_text(q.entry), '/admin/petty-cash');
    end if;
  end if;
end $$;

-- 3. Super admin: approve (entry removed) or reject ----------------------
create or replace function public.petty_cash_delete_decide(p_request uuid, p_approve boolean, p_note text default '')
returns void language plpgsql security definer set search_path = public, extensions as $$
declare q public.petty_cash_delete_requests; r public.petty_cash; me text := public.pc_my_name(); who uuid;
begin
  if not public.is_super_admin() then raise exception 'Only the super admin can approve a delete'; end if;
  select * into q from public.petty_cash_delete_requests where id = p_request for update;
  if not found or q.status <> 'forwarded' then raise exception 'This request is not waiting for your approval'; end if;
  if not p_approve and coalesce(trim(p_note), '') = '' then raise exception 'Write why the delete is rejected'; end if;
  if p_approve then
    select * into r from public.petty_cash where id = q.entry_id for update;
    if found then
      delete from public.petty_cash where id = r.id;
      q.entry := to_jsonb(r);                                      -- the entry exactly as it was removed
    end if;
  end if;
  update public.petty_cash_delete_requests
     set status = case when p_approve then 'approved' else 'rejected' end,
         entry = q.entry, decided_by = auth.uid(), decided_by_name = me,
         decision_note = coalesce(trim(p_note), ''), decided_at = now()
   where id = p_request;
  -- tell whoever asked, the entry's owner, the transfer receiver and the accountant who checked it (once each)
  for who in select distinct x from unnest(array[q.requested_by, q.staff_id, q.to_staff_id, q.accountant_id]) x
              where x is not null and x is distinct from auth.uid() loop
    perform public.notify_staff_one(who, 'petty_cash',
      case when p_approve then 'Petty cash entry deleted' else 'Delete request rejected' end,
      public.pc_entry_text(q.entry) || ' · ' || me
        || case when coalesce(trim(p_note), '') <> '' then ': ' || trim(p_note) else '' end,
      '/admin/petty-cash');
  end loop;
end $$;

-- Whoever asked can withdraw a request that is still open
create or replace function public.petty_cash_delete_withdraw(p_request uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from public.petty_cash_delete_requests
   where id = p_request and requested_by = auth.uid() and status in ('requested', 'forwarded');
  if not found then raise exception 'Only an open request you made can be withdrawn'; end if;
end $$;

revoke all on function public.petty_cash_request_delete(uuid, text) from public, anon;
revoke all on function public.petty_cash_delete_check(uuid, boolean, text) from public, anon;
revoke all on function public.petty_cash_delete_decide(uuid, boolean, text) from public, anon;
revoke all on function public.petty_cash_delete_withdraw(uuid) from public, anon;
grant execute on function public.petty_cash_request_delete(uuid, text) to authenticated;
grant execute on function public.petty_cash_delete_check(uuid, boolean, text) to authenticated;
grant execute on function public.petty_cash_delete_decide(uuid, boolean, text) to authenticated;
grant execute on function public.petty_cash_delete_withdraw(uuid) to authenticated;
