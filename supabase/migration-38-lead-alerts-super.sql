-- =====================================================================
-- Migration 38: every lead update goes to the super admin's phone, as it happens
--  * New lead, stage change, reassignment, follow-up date, edited details,
--    a note added, or a lead deleted: each sends one phone alert (and a row in
--    the staff bell) to every super admin.
--  * Not sent for changes the super admin makes himself.
--  * Phone only: kind 'lead' is not one of the kinds the notify function emails.
-- Run once in Supabase -> SQL Editor, after migration 37. Safe to run again.
-- =====================================================================

create or replace function public.lead_alert_supers(p_lead uuid, p_title text, p_body text)
returns void language plpgsql security definer set search_path = public as $$
declare s record;
begin
  for s in select id from public.profiles where role = 'admin' and is_super and id is distinct from auth.uid() loop
    begin
      perform public.notify_staff(s.id, 'lead', p_title, p_body,
        case when p_lead is null then '/admin/leads' else '/admin/leads/' || p_lead end);
    exception when others then null;   -- an alert must never block saving the lead
    end;
  end loop;
end;
$$;
revoke all on function public.lead_alert_supers(uuid, text, text) from public, anon, authenticated;

create or replace function public.lead_actor() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select nullif(full_name, '') from public.profiles where id = auth.uid()), 'App');
$$;
revoke all on function public.lead_actor() from public, anon, authenticated;

-- Leads: added, changed, deleted
create or replace function public.trg_lead_alerts() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  who text := public.lead_actor();
  parts text[] := '{}';
  nm text;
  changed text;
begin
  if tg_op = 'INSERT' then
    perform public.lead_alert_supers(new.id, 'New lead: ' || new.name,
      'by ' || who || ' · ' || public.lead_stage_label(new.stage)
      || coalesce(' · ' || nullif(new.location, ''), '') || coalesce(' · ' || nullif(new.phone, ''), ''));
    return null;
  end if;

  if tg_op = 'DELETE' then
    perform public.lead_alert_supers(null, 'Lead deleted: ' || old.name, 'by ' || who);
    return null;
  end if;

  if new.stage is distinct from old.stage then
    parts := parts || (public.lead_stage_label(old.stage) || ' → ' || public.lead_stage_label(new.stage)
      || case when public.lead_stage_kind(new.stage) = 'lost' and new.lost_reason <> '' then ' (' || new.lost_reason || ')' else '' end);
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    select full_name into nm from public.profiles where id = new.assigned_to;
    parts := parts || ('assigned to ' || coalesce(nullif(nm, ''), 'nobody'));
  end if;
  if new.next_follow_up is distinct from old.next_follow_up then
    parts := parts || case when new.next_follow_up is null then 'follow-up date removed'
                           else 'follow-up ' || to_char(new.next_follow_up, 'DD Mon') end;
  end if;
  -- any other field (name, phone, budget, place…), named in plain words
  select string_agg(case key when 'plot_size' then 'plot size' when 'project_type' then 'project type'
                             when 'location' then 'place' when 'notes' then 'notes' else key end, ', ' order by key)
    into changed
    from jsonb_each(to_jsonb(new) - array['updated_at','stage','assigned_to','next_follow_up','lost_reason','created_at','created_by','id']) n
    join jsonb_each(to_jsonb(old)) o using (key)
   where n.value is distinct from o.value;
  if changed is not null then parts := parts || (changed || ' changed'); end if;

  if array_length(parts, 1) is null then return null; end if;
  perform public.lead_alert_supers(new.id, 'Lead updated: ' || new.name,
    array_to_string(parts, ' · ') || ' · by ' || who);
  return null;
end;
$$;

drop trigger if exists lead_alerts on public.leads;
create trigger lead_alerts after insert or update or delete on public.leads
  for each row execute function public.trg_lead_alerts();

-- Notes written by staff (not the automatic history lines)
create or replace function public.trg_lead_note_alerts() returns trigger
language plpgsql security definer set search_path = public as $$
declare nm text;
begin
  if new.kind <> 'note' then return null; end if;
  select name into nm from public.leads where id = new.lead_id;
  perform public.lead_alert_supers(new.lead_id, 'Note on lead: ' || coalesce(nm, 'lead'),
    coalesce(nullif(new.author_name, ''), public.lead_actor()) || ': ' || new.body);
  return null;
end;
$$;

drop trigger if exists lead_note_alerts on public.lead_notes;
create trigger lead_note_alerts after insert on public.lead_notes
  for each row execute function public.trg_lead_note_alerts();
