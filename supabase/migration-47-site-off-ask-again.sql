-- =====================================================================
-- Migration 47: a rejected site off that is asked again goes back for approval
--  When the site-off request was made by an admin or PM (someone who can
--  approve), editing the reason after a rejection kept it "rejected": no
--  alert went out and the day planner kept showing the site as not planned.
--  Now editing the reason (or client message) of a rejected site off makes it
--  "Site off requested" again, and the approvers get the usual alert.
--  Also reopens the rejected site offs for today and later whose reason was
--  edited after they were rejected.
-- Run once in Supabase -> SQL Editor, after migration 46. Safe to run again.
-- =====================================================================

create or replace function public.site_leave_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  new.updated_at := now();
  if auth.uid() is null then return new; end if;
  if public.can_approve(new.project_id) then
    if tg_op = 'INSERT' then
      new.created_by := coalesce(new.created_by, auth.uid());
      if new.created_by = auth.uid() and new.status = 'pending' then new.status := 'approved'; end if;  -- admin's own: approved
    end if;
    -- a rejected site off whose reason is edited goes back for approval (it was asked again)
    if tg_op = 'UPDATE' and old.status = 'rejected' and new.status = 'rejected'
       and (new.reason is distinct from old.reason or new.client_message is distinct from old.client_message) then
      new.status := 'pending'; new.decided_by := null; new.decided_at := null;
    end if;
    if new.status <> 'pending' and (tg_op = 'INSERT' or new.status is distinct from old.status) then
      new.decided_by := auth.uid(); new.decided_at := now();
    end if;
    return new;
  end if;
  if new.leave_date < today then raise exception 'Pick today or a future date'; end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
  else
    if old.leave_date < today then raise exception 'Past days can no longer be changed'; end if;
    new.created_by := old.created_by;
  end if;
  new.status := 'pending'; new.admin_note := case when tg_op = 'INSERT' then '' else old.admin_note end;
  new.decided_by := null; new.decided_at := null;
  return new;
end $$;

-- reopen the ones already edited after rejection (17 Dec onwards)
update public.site_leaves
   set status = 'pending', decided_by = null, decided_at = null
 where status = 'rejected'
   and leave_date >= (now() at time zone 'Asia/Kolkata')::date
   and decided_at is not null and updated_at > decided_at + interval '5 seconds';
