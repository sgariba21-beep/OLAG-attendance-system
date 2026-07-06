-- Enable pg_net so net.http_post() is available for the mark-absent cron job.
-- Previous migrations (20260612120000, 20260702120000) assumed the "net" schema
-- already existed, but pg_net was never actually installed on this project,
-- causing cron.schedule's job to fail with "schema net does not exist".
create extension if not exists pg_net;
