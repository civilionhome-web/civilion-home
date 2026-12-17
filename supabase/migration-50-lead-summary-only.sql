-- =====================================================================
-- Migration 50: leads — one evening summary instead of an alert for every change
--  * Stops the instant alerts for each lead change and each note (migration 38).
--  * The 5 pm (Dubai) summary now covers the whole day:
--      - new leads added today
--      - won today, lost today (with reason)
--      - other stage changes today (old → new)
--      - followed up today (a note written)
--      - follow-ups still due / overdue, and how many are due tomorrow
--  * Same people as before (super admin; the admin gets a copy). Phone and bell, no email.
-- Run once in Supabase -> SQL Editor, after migration 49. Safe to run again.
-- =====================================================================

drop trigger if exists lead_alerts on public.leads;
drop trigger if exists lead_note_alerts on public.lead_notes;

create or replace function public.lead_evening_summary() returns int
language plpgsql security definer set search_path = public as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  day_start timestamptz := (today::timestamp at time zone 'Asia/Kolkata');
  new_n int; new_names text;
  won_n int; won_names text;
  lost_n int; lost_names text;
  chg_n int; chg_names text;
  done_n int; done_names text;
  due_n int; late_n int; due_names text;
  tom_n int;
  title text; body text; head text[] := '{}';
  s record; n int := 0;
begin
  -- new leads added today
  select count(*), string_agg(name || coalesce(' (' || nullif(location, '') || ')', ''), ', ' order by created_at)
    into new_n, new_names
    from public.leads where created_at >= day_start;

  -- stage changed today, by where the lead is now
  with moved as (
    select l.id, l.name, l.lost_reason, st.kind,
           (select x.body from public.lead_notes x
             where x.lead_id = l.id and x.kind = 'stage' and x.created_at >= day_start
             order by x.created_at desc limit 1) as last_move
      from public.leads l
      join public.lead_stages st on st.key = l.stage
     where exists (select 1 from public.lead_notes x
                    where x.lead_id = l.id and x.kind = 'stage' and x.created_at >= day_start)
  )
  select count(*) filter (where kind = 'won'),
         string_agg(name, ', ' order by name) filter (where kind = 'won'),
         count(*) filter (where kind = 'lost'),
         string_agg(name || coalesce(' (' || nullif(lost_reason, '') || ')', ''), ', ' order by name) filter (where kind = 'lost'),
         count(*) filter (where kind not in ('won', 'lost')),
         string_agg(name || ': ' || last_move, '; ' order by name) filter (where kind not in ('won', 'lost'))
    into won_n, won_names, lost_n, lost_names, chg_n, chg_names
    from moved;

  -- followed up today (a note written today)
  select count(*), string_agg(name, ', ' order by name)
    into done_n, done_names
    from public.leads l
   where exists (select 1 from public.lead_notes x
                  where x.lead_id = l.id and x.kind = 'note' and x.created_at >= day_start);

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

  if new_n + won_n + lost_n + chg_n + done_n + due_n + tom_n = 0 then return 0; end if;

  if new_n > 0 then head := head || (new_n || ' new'); end if;
  if won_n > 0 then head := head || (won_n || ' won'); end if;
  if lost_n > 0 then head := head || (lost_n || ' lost'); end if;
  if chg_n > 0 then head := head || (chg_n || ' moved'); end if;
  if done_n > 0 then head := head || (done_n || ' followed up'); end if;
  if due_n > 0 then head := head || (due_n || ' due' || case when late_n > 0 then ' (' || late_n || ' late)' else '' end); end if;
  title := 'Leads today: ' || coalesce(nullif(array_to_string(head, ' · '), ''), 'nothing new');

  body := concat_ws(E'\n',
            case when new_n > 0 then 'New: ' || new_names end,
            case when won_n > 0 then 'Won: ' || won_names end,
            case when lost_n > 0 then 'Lost: ' || lost_names end,
            case when chg_n > 0 then 'Stage changed: ' || chg_names end,
            case when due_n > 0 then 'Follow-up due: ' || due_names end,
            case when done_n > 0 then 'Followed up: ' || done_names end,
            case when tom_n > 0 then 'Due tomorrow: ' || tom_n end);

  for s in select id from public.profiles where role = 'admin' and is_super loop
    begin
      perform public.notify_staff(s.id, 'lead', title, left(body, 1500),
        case when due_n > 0 then '/admin/leads?due=1' else '/admin/leads' end);
      n := n + 1;
    exception when others then null;
    end;
  end loop;
  return n;
end;
$$;
revoke all on function public.lead_evening_summary() from public, anon, authenticated;
