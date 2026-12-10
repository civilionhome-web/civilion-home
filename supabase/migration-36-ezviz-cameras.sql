-- =====================================================================
-- Migration 36: EZVIZ cameras play inside the app
--  * A camera can now be of type 'ezviz': staff enter its serial number,
--    channel and (if the camera's video is encrypted) its verification code.
--  * The Edge Function "ezviz" hands the app a short-lived EZVIZ key:
--      staff get a key for all cameras;
--      a client gets a key from an EZVIZ sub-account that can only view
--      the cameras of their own project.
--  * ezviz_state holds those keys and sub-accounts. Only the Edge Function
--    (service role) can read or write it; no one in the app can.
-- Run once in Supabase -> SQL Editor, after migration 35. Safe to run again.
-- =====================================================================
alter table public.cameras drop constraint if exists cameras_stream_type_check;
alter table public.cameras add constraint cameras_stream_type_check
  check (stream_type in ('hls', 'embed', 'image', 'ezviz'));
alter table public.cameras add column if not exists ezviz_serial text;
alter table public.cameras add column if not exists ezviz_channel int not null default 1;

create table if not exists public.ezviz_state (
  key         text primary key,          -- 'main' or 'project:<project id>'
  token       text,
  domain      text,
  expires_at  timestamptz,
  account_id  text,                      -- EZVIZ sub-account of a project
  devices     text,                      -- serials the sub-account may view, as last set
  updated_at  timestamptz not null default now()
);
alter table public.ezviz_state enable row level security;   -- no policies: app users cannot see it
revoke all on public.ezviz_state from anon, authenticated;
