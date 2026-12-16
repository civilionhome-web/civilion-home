-- =====================================================================
-- Migration 48: a client's chat message alerts the team at once
--  When a client writes in the chat, these people get a phone alert right
--  away (not held for the combined alert times):
--   * every admin (the super admin included)
--   * office admins
--   * the project's PM
--  The alert opens that project's Chat tab. Each message is its own alert
--  (kind 'chat_client'; push and bell, no email).
-- Run once in Supabase -> SQL Editor, after migration 47. Safe to run again.
-- =====================================================================

create or replace function public.trg_client_message_staff() returns trigger
language plpgsql security definer set search_path = public as $$
declare site text; pm uuid; who text; u record;
begin
  if new.from_staff or new.auto then return null; end if;
  select name, pm_id into site, pm from public.projects where id = new.project_id;
  who := coalesce(nullif(new.sender_name, ''), 'Client');
  begin   -- an alert problem must never stop the client's message
  for u in
    select id from public.profiles
     where id is distinct from new.sender_id
       and (role = 'admin' or (role = 'staff' and coalesce(is_office_admin, false)) or id = pm)
  loop
    perform public.notify_staff_now(u.id, 'chat_client',
      'Client message: ' || coalesce(site, 'project'),
      who || ': ' || case when coalesce(new.body, '') <> '' then left(new.body, 300) else 'sent a photo' end,
      '/admin/project/' || new.project_id || '?tab=Chat');
  end loop;
  exception when others then null;
  end;
  return null;
end $$;

drop trigger if exists client_message_staff on public.messages;
create trigger client_message_staff after insert on public.messages
  for each row execute function public.trg_client_message_staff();
