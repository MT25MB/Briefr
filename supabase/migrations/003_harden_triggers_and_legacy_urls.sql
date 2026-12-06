-- Hardening pass after 001_init.sql and 002_triage_fields.sql.
-- 1. Trigger functions run via triggers only. Nothing in the client API needs
--    to call them directly, so remove EXECUTE from public roles.
-- 2. Older builds synced private calendar capability URLs. Briefr no longer
--    writes them to the database, so scrub any legacy values already stored.

revoke all on function public.briefr_handle_new_user() from public, anon, authenticated;
revoke all on function public.briefr_set_updated_at() from public, anon, authenticated;

update public.calendar_sources
set feed_url = null
where feed_url is not null;

update public.calendar_sources
set config = config - 'calendarUrl'
where config ? 'calendarUrl';
