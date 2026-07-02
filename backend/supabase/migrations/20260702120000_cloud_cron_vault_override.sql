-- Cloud migration: repoint mark-absent cron at the cloud project URL and rotated
-- cron secret, both stored in Vault so plaintext never lands in migration history.
-- Supersedes the Docker-host command from 20260612120000_fix_mark_absent_cron_auth.sql.
-- Schedule unchanged: 15:00 UTC daily (= 15:00 Ghana time, UTC+0).
select cron.unschedule('mark-absent-daily');

select cron.schedule(
  'mark-absent-daily',
  '0 15 * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'supabase_project_url')
           || '/functions/v1/mark-absent',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
    ),
    body := '{}'::jsonb
  );
  $$
);
