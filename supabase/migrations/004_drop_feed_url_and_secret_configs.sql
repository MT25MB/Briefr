-- After 003_harden_triggers_and_legacy_urls.sql.
-- Private calendar capability URLs (Apple/Proton ICS links, CalDAV calendar
-- URLs) are bearer secrets that live only in the browser. The client no
-- longer writes or reads those rows, so remove them and the legacy column,
-- scrub any secret-shaped keys from config, and pin both with constraints.

delete from public.calendar_sources
where provider not in ('google', 'notion');

update public.calendar_sources
set config = config - 'token' - 'apiKey' - 'api_key' - 'secret' - 'password' - 'feed_url' - 'calendarUrl' - 'url'
where config ?| array['token', 'apiKey', 'api_key', 'secret', 'password', 'feed_url', 'calendarUrl', 'url'];

alter table public.calendar_sources
  add constraint calendar_sources_provider_check
  check (provider in ('google', 'notion'));

alter table public.calendar_sources
  add constraint calendar_sources_config_no_secrets_check
  check (not (config ?| array['token', 'apiKey', 'api_key', 'secret', 'password', 'feed_url', 'calendarUrl', 'url']));

alter table public.calendar_sources drop column if exists feed_url;
