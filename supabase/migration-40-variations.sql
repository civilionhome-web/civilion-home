-- =====================================================================
-- Migration 40: Decisions become Variations
--  * Each variation records why it happens (the client's own change, a
--    material price increase, a site condition, a design change, an
--    authority requirement, other), what the client initially chose, and
--    optionally the quantity, unit and original rate.
--  * Each option can carry a new rate. When the quantity and both rates are
--    known, its cost difference = quantity × (new rate − original rate),
--    worked out here so it is always right.
--  * The client must tick a confirmation before approving: the agreement
--    text and time are stored. Staff cannot approve for the client.
--  * After the client has approved, only staff can reopen a variation.
--  * The invoice (or credit) is still created automatically on approval.
-- Run once in Supabase -> SQL Editor, after migration 39. Safe to run again.
-- =====================================================================

alter table public.approvals add column if not exists category text not null default 'client_change';
do $$ begin
  alter table public.approvals add constraint approvals_category_check
    check (category in ('client_change','price_increase','site_condition','design_change','authority','other'));
exception when duplicate_object then null; end $$;
alter table public.approvals add column if not exists original_choice text not null default '';
alter table public.approvals add column if not exists unit text not null default '';
alter table public.approvals add column if not exists quantity numeric(14,3) check (quantity is null or quantity > 0);
alter table public.approvals add column if not exists original_rate numeric(14,2) check (original_rate is null or original_rate >= 0);
alter table public.approvals add column if not exists client_agreement text not null default '';
alter table public.approvals add column if not exists client_agreed_at timestamptz;

alter table public.approval_options add column if not exists new_rate numeric(14,2) check (new_rate is null or new_rate >= 0);

create or replace function public.variation_category_label(c text) returns text
language sql immutable as $$
  select case c when 'client_change' then 'Your change' when 'price_increase' then 'Price increase'
                when 'site_condition' then 'Site condition' when 'design_change' then 'Design change'
                when 'authority' then 'Authority requirement' else 'Other' end;
$$;

-- Option cost difference from the rates, when quantity and both rates are known
create or replace function public.trg_option_rate_delta() returns trigger
language plpgsql security definer set search_path = public as $$
declare a public.approvals;
begin
  select * into a from public.approvals where id = new.approval_id;
  if new.new_rate is not null and a.quantity is not null and a.original_rate is not null then
    new.cost_delta := round(a.quantity * (new.new_rate - a.original_rate), 2);
  end if;
  return new;
end;
$$;
drop trigger if exists option_rate_delta on public.approval_options;
create trigger option_rate_delta before insert or update on public.approval_options
  for each row execute function public.trg_option_rate_delta();

-- …and again for its options if the quantity or original rate is changed later
create or replace function public.trg_variation_rates_changed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.quantity is distinct from old.quantity or new.original_rate is distinct from old.original_rate then
    update public.approval_options set new_rate = new_rate where approval_id = new.id and new_rate is not null;
  end if;
  return null;
end;
$$;
drop trigger if exists variation_rates_changed on public.approvals;
create trigger variation_rates_changed after update of quantity, original_rate on public.approvals
  for each row execute function public.trg_variation_rates_changed();

-- Client approves an option, after ticking the confirmation
create or replace function public.decide_approval(p_approval uuid, p_option uuid, p_agree boolean) returns void
language plpgsql security definer set search_path = public as $$
declare a public.approvals; o public.approval_options; who text; agreement text; amt text;
begin
  select * into a from public.approvals where id = p_approval for update;
  if a.id is null then raise exception 'Variation not found'; end if;
  if not public.can_view_project(a.project_id) then raise exception 'Not allowed'; end if;
  if public.is_staff() then raise exception 'Only the client can approve a variation.'; end if;
  if a.status <> 'open' then raise exception 'This variation is already closed'; end if;
  if not coalesce(p_agree, false) then
    raise exception 'Please tick the box to confirm you approve this variation.';
  end if;
  select * into o from public.approval_options where id = p_option and approval_id = p_approval;
  if o.id is null then raise exception 'Option not found'; end if;
  select coalesce(nullif(full_name, ''), nullif(phone, ''), email) into who from public.profiles where id = auth.uid();
  amt := case when o.cost_delta > 0 then 'increases the project cost by ' || public.inr_text(o.cost_delta)
              when o.cost_delta < 0 then 'reduces the project cost by ' || public.inr_text(-o.cost_delta)
              else 'does not change the project cost' end;
  agreement := 'I approve this variation' || coalesce(' (' || nullif(a.reference, '') || ')', '') || ': '
    || coalesce(nullif(a.original_choice, '') || ' → ', '') || o.name || '. I understand it ' || amt
    || case when o.cost_delta <> 0 then ' and that an invoice for it is added to my bills automatically.' else '.' end;
  update public.approvals
     set status = 'decided', chosen_option_id = o.id, decided_by = auth.uid(),
         decided_by_name = coalesce(who, ''), decided_at = now(),
         client_agreement = agreement, client_agreed_at = now()
   where id = a.id;
  perform public.bill_variation(a.id);     -- extra cost or saving → invoice on the same date
end;
$$;
revoke all on function public.decide_approval(uuid, uuid, boolean) from public, anon;
grant execute on function public.decide_approval(uuid, uuid, boolean) to authenticated;

-- The old way (no confirmation) is closed
create or replace function public.decide_approval(p_approval uuid, p_option uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  raise exception 'Please refresh the app (pull down or reopen it) to approve this variation.';
end;
$$;

-- Invoice line says what changed
create or replace function public.bill_variation(p_approval uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  a public.approvals; o public.approval_options;
  d date; next_no int;
begin
  select * into a from public.approvals where id = p_approval;
  if a.id is null or a.status <> 'decided' then return; end if;
  select * into o from public.approval_options where id = a.chosen_option_id;
  if o.id is null or o.cost_delta = 0 then return; end if;
  if exists (select 1 from public.bills where approval_id = a.id) then return; end if;
  d := coalesce((a.decided_at at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date);
  perform pg_advisory_xact_lock(hashtext(a.project_id::text));
  select coalesce(max(number), 0) + 1 into next_no from public.bills where project_id = a.project_id;
  insert into public.bills (project_id, number, title, amount, details, status, due_date, kind, approval_id)
  values (a.project_id, next_no,
          case when o.cost_delta > 0 then 'Variation · ' else 'Variation credit · ' end || a.title,
          o.cost_delta,
          concat_ws(' · ', nullif(a.reference, ''), public.variation_category_label(a.category),
                    coalesce(nullif(a.original_choice, '') || ' → ', '') || o.name,
                    case when o.new_rate is not null and a.quantity is not null and a.original_rate is not null
                         then trim(to_char(a.quantity, 'FM999999990.###')) || ' ' || a.unit || ' × (' || public.inr_text(o.new_rate) || ' − ' || public.inr_text(a.original_rate) || ')' end,
                    'approved by ' || coalesce(nullif(a.decided_by_name, ''), 'client') || ' on ' || to_char(d, 'DD Mon YYYY'),
                    case when o.cost_delta < 0 then 'reduces the amount due' end),
          'due', d, 'variation', a.id)
  on conflict do nothing;
end;
$$;
revoke all on function public.bill_variation(uuid) from public, anon, authenticated;

-- After approving, only staff can reopen a variation
create or replace function public.undo_decision(p_approval uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  a public.approvals; o public.approval_options; b public.bills;
  who text; staff boolean := public.is_staff(); note text;
begin
  select * into a from public.approvals where id = p_approval for update;
  if a.id is null then raise exception 'Variation not found'; end if;
  if not public.can_view_project(a.project_id) then raise exception 'Not allowed'; end if;
  if not staff then raise exception 'You have approved this variation. To change it, please message your project manager.'; end if;
  if a.status <> 'decided' then raise exception 'This variation has no approval to cancel'; end if;
  select * into o from public.approval_options where id = a.chosen_option_id;
  select * into b from public.bills where approval_id = a.id;
  if b.id is not null and b.status = 'paid' then
    raise exception 'The invoice for this variation is already paid. Cancel or adjust the invoice first.';
  end if;
  if b.id is not null then delete from public.bills where id = b.id; end if;
  update public.approvals
     set status = 'open', chosen_option_id = null, decided_by = null, decided_by_name = '', decided_at = null,
         client_agreement = '', client_agreed_at = null
   where id = a.id;
  select coalesce(nullif(full_name, ''), nullif(phone, ''), email) into who from public.profiles where id = auth.uid();
  note := 'Reopened the variation "' || a.title || '"' || coalesce(' (was: ' || o.name || ')', '')
          || case when b.id is not null then '. Invoice ' || lpad(b.number::text, 2, '0') || ' has been cancelled.' else '.' end
          || ' Please review and approve again.';
  insert into public.messages (project_id, sender_id, sender_name, from_staff, body)
  values (a.project_id, auth.uid(), coalesce(who, ''), true, note);
  return case when b.id is not null then 'bill_cancelled' else 'reopened' end;
end;
$$;
revoke all on function public.undo_decision(uuid) from public, anon;
grant execute on function public.undo_decision(uuid) to authenticated;

-- Client alert wording
create or replace function public.trg_notify_approvals() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'open' and (tg_op = 'INSERT' or old.status in ('cancelled', 'decided')) then
    perform public.notify(new.project_id, 'decision', 'Variation for your approval: ' || new.title,
      coalesce(nullif(new.description, ''), 'Open the app to see what changes and the cost difference.'), '/approvals');
  end if;
  return null;
end;
$$;
