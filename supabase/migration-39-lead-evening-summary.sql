-- =====================================================================
-- Migration 39: 5 pm (Dubai) lead follow-up summary for the super admin
--  * Every day at 13:00 UTC (5 pm Dubai, 6:30 pm India) one phone alert to
--    each super admin:
--      - followed up today: leads with a note or stage change written today
--      - still due: open leads whose follow-up date is today or earlier,
--        with who it is assigned to and how many days overdue
--      - due tomorrow: how many
--  * Phone only (kind 'lead' is never emailed). Skipped on a day with nothing to report.
-- Run once in Supabase -> SQL Editor, after migration 38. Safe to run again.
-- =====================================================================

create or replace function public.lead_evening_summary() returns int
language plpgsql security definer set search_path = public as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  day_start timestamptz := (today::timestamp at time zone 'Asia/Kolkata');
  done_n int; done_names text;
  due_n int; late_n int; due_names text;
  tom_n int;
  title text; body text;
  s record; n int := 0;
begin
  -- followed up today (a note or stage change written today by anyone)
  select count(*), string_agg(name, ', ' order by name)
    into done_n, done_names
    from public.leads l
   where exists (select 1 from public.lead_notes x
                  where x.lead_id = l.id and x.kind in ('note', 'stage') and x.created_at >= day_start);

  -- still due (open stages, follow-up today or earlier, nothing written today)
  select count(*), count(*) filter (where l.next_follow_up < today),
         string_agg(l.name
             || coalesce(' (' || nullif(split_part(coalesce(p.full_name, ''), ' ', 1), '')
                  || case when l.next_follow_up < today then ', ' || (today - l.next_follow_up) || 'd late' else '' end || ')',
                  case when l.next_follow_up < today then ' (' || (today - l.next_follow_up) || 'd late)' else '' end),
           ', ' order by l.next_follow_up, l.name)
    into due_n, late_n, due_names
    from public.leads l
    join public.lead_stages st on st.key = l.stage and st.kind = 'open'
    left join public.profiles p on p.id = l.assigned_to
   where l.next_follow_up is not null and l.next_follow_up <= today
     and not exists (select 1 from public.lead_notes x
                      where x.lead_id = l.id and x.kind in ('note', 'stage') and x.created_at >= day_start);

  select count(*) into tom_n
    from public.leads l join public.lead_stages st on st.key = l.stage and st.kind = 'open'
   where l.next_follow_up = today + 1;

  if done_n = 0 and due_n = 0 and tom_n = 0 then return 0; end if;

  title := 'Leads today: ' || done_n || ' followed up, ' || due_n || ' still due'
           || case when late_n > 0 then ' (' || late_n || ' overdue)' else '' end;
  body := concat_ws(E'\n',
            case when due_n > 0 then 'Still due: ' || due_names end,
            case when done_n > 0 then 'Done today: ' || done_names end,
            case when tom_n > 0 then 'Due tomorrow: ' || tom_n end);

  for s in select id from public.profiles where role = 'admin' and is_super loop
    begin
      perform public.notify_staff(s.id, 'lead', title, left(body, 900),
        case when due_n > 0 then '/admin/leads?due=1' else '/admin/leads' end);
      n := n + 1;
    exception when others then null;
    end;
  end loop;
  return n;
end;
$$;
revoke all on function public.lead_evening_summary() from public, anon, authenticated;

select cron.unschedule('lead-evening-summary') where exists (select 1 from cron.job where jobname = 'lead-evening-summary');
select cron.schedule('lead-evening-summary', '0 13 * * *', $$select public.lead_evening_summary()$$);
