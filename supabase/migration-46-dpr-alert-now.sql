-- =====================================================================
-- Migration 46: "Consolidated DPR" alert goes out at once
--  Since migration 41 it used kind 'plan_new', so it waited for the next
--  combined alert time (last one 9:30 pm IST). A DPR sent after 9:30 pm
--  reached the admins only next morning, after the 9 pm "not sent" alert.
--  It is one report for the whole day, so it now goes immediately
--  (kind 'dpr_sent': push and bell, no email). Copies to admin and
--  office admin are unchanged.
-- Run once in Supabase -> SQL Editor, after migration 45. Safe to run again.
-- =====================================================================

create or replace function public.trg_dpr_report_sent() returns trigger
language plpgsql security definer set search_path = public as $$
declare who text; a record;
begin
  select coalesce(nullif(full_name, ''), 'Staff') into who from public.profiles where id = new.sent_by;
  for a in select id from public.profiles where role = 'admin' and id is distinct from new.sent_by loop
    perform public.notify_staff(a.id, 'dpr_sent',
      case when tg_op = 'INSERT' then 'Consolidated DPR: ' else 'Consolidated DPR updated: ' end || to_char(new.report_date, 'Dy DD Mon'),
      coalesce(who, 'Staff') || ' · ' || new.sites || case when new.sites = 1 then ' site' else ' sites' end
        || ' · ' || new.workers || ' workers'
        || case when new.issues > 0 then ' · ' || new.issues || ' with issues' else ' · no issues' end,
      '/admin/dpr?date=' || new.report_date);
  end loop;
  return null;
end $$;
