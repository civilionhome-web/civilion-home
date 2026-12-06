-- =====================================================================
-- Migration 33: every client notification also appears in the client's chat
--  Bills, decisions, updates, documents, daily logs, site-offs...: each
--  notification is also posted in that project's chat as a message from
--  "Civilion Home", with an Open link to the page it is about.
--  * These automatic messages do not send a second "new message" alert.
--  * Only the app can post them; nobody can post as "Civilion Home".
--  * Chat messages themselves are not copied again.
-- Run once in Supabase -> SQL Editor, after migration 32. Safe to run again.
-- =====================================================================
alter table public.messages add column if not exists auto boolean not null default false;
alter table public.messages add column if not exists link text;

-- Sender details always come from the signed-in person; an automatic message only from notify()
create or replace function public.fill_message_sender() returns trigger
language plpgsql security definer set search_path = public as $$
declare p public.profiles;
begin
  if new.auto and current_setting('civ.auto_msg', true) = '1' then
    new.sender_id   := null;
    new.from_staff  := true;
    new.sender_name := 'Civilion Home';
    new.created_at  := now();
    return new;
  end if;
  new.auto := false;
  new.link := null;
  select * into p from public.profiles where id = auth.uid();
  new.sender_id   := auth.uid();
  new.from_staff  := coalesce(p.role in ('staff','admin'), false);
  new.sender_name := coalesce(nullif(p.full_name, ''), case when new.from_staff then 'Civilion team' else 'Client' end);
  new.created_at  := now();
  return new;
end;
$$;

-- No "message" alert for the automatic copies (the notification itself was the alert)
create or replace function public.trg_notify_messages() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.from_staff and not new.auto then
    perform public.notify(new.project_id, 'message', 'Message from ' || coalesce(nullif(new.sender_name, ''), 'Civilion team'),
      case when new.body <> '' then new.body else 'Sent you a photo' end, '/chat');
  end if;
  return null;
end;
$$;

-- Create a notification, and post the same news in the project's chat
create or replace function public.notify(p_project uuid, p_kind text, p_title text, p_body text, p_link text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare nid uuid;
begin
  insert into public.notifications (project_id, kind, title, body, link)
  values (p_project, p_kind, left(p_title, 140), left(coalesce(p_body, ''), 400), p_link)
  returning id into nid;
  if p_kind <> 'message' then
    begin
      perform set_config('civ.auto_msg', '1', true);
      insert into public.messages (project_id, body, auto, link)
      values (p_project, left(p_title, 140) || case when coalesce(p_body, '') <> '' then E'\n' || left(p_body, 400) else '' end, true, p_link);
      perform set_config('civ.auto_msg', '', true);
    exception when others then
      perform set_config('civ.auto_msg', '', true);   -- the chat copy must never stop the notification
    end;
  end if;
  -- hand it to the Edge Function for push + email (does nothing harmful if it isn't deployed yet)
  begin
    perform net.http_post(
      url := 'https://uflbaasiqfpafltbgfqf.supabase.co/functions/v1/notify',
      body := jsonb_build_object('id', nid),
      headers := '{"Content-Type": "application/json"}'::jsonb);
  exception when others then null;
  end;
end;
$$;
revoke all on function public.notify(uuid, text, text, text, text) from public, anon, authenticated;
