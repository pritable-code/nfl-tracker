-- Zeitplan. Vorher beide Platzhalter ersetzen, dann im SQL Editor ausfuehren.
--   PROJEKT   = Teil vor ".supabase.co" in deiner Projekt-URL
--   CRONWERT  = derselbe Wert wie das Secret CRON_SECRET
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('nfl-jobs', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://vxbssssgqfmfevfhbuzr.supabase.co/functions/v1/dynamic-worker',
    headers := '{"Content-Type":"application/json","x-cron-secret":"CRONWERT"}'::jsonb,
    body := '{"action":"cron"}'::jsonb,
    timeout_milliseconds := 60000)
$$);
