-- =====================================================================
-- Migration 37: EZVIZ cameras shared to the client's own EZVIZ app (free)
--  * New camera type 'ezviz_app': the camera is shared from the company
--    EZVIZ account to the client's EZVIZ account (EZVIZ app -> Family &
--    Guests -> Add Sharing). Civilion Home shows a button that opens the
--    EZVIZ app; the video plays there.
--  * shared_with_client: staff tick it once the client has accepted the share.
-- Run once in Supabase -> SQL Editor, after migration 36. Safe to run again.
-- =====================================================================
alter table public.cameras drop constraint if exists cameras_stream_type_check;
alter table public.cameras add constraint cameras_stream_type_check
  check (stream_type in ('hls', 'embed', 'image', 'ezviz', 'ezviz_app'));
alter table public.cameras add column if not exists shared_with_client boolean not null default false;
