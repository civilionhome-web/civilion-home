-- =====================================================================
-- Migration 44: all staff can manage lead stages (add, rename, hide, reorder)
--  * Before, only admins could. Deleting a stage that leads use is still
--    blocked, and at least one visible stage of each kind must remain.
-- Run once in Supabase -> SQL Editor, after migration 43. Safe to run again.
-- =====================================================================
drop policy if exists "lead stages admin" on public.lead_stages;
drop policy if exists "lead stages staff" on public.lead_stages;
create policy "lead stages staff" on public.lead_stages for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
