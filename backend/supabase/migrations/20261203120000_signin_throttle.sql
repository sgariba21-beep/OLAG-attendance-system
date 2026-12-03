-- =====================================================================
-- Sign-in throttle for the dashboard
-- =====================================================================
-- Problem:
--   The login page's "3 tries, then wait 5 minutes" lives in the browser's
--   localStorage: a script calling /api/signin directly never sees it. And
--   Supabase's own per-IP sign-in limit counts the IP of the Vercel server
--   that calls it, not the person guessing.
--
-- This migration (with frontend/app/api/signin/route.ts) counts FAILED
-- sign-ins on the server, by email (stored only as a SHA-256 hash) and by the
-- caller's IP, over the last 15 minutes:
--   * 5 failures for one email from one IP    -> that pair waits
--   * 10 failures for one email from any IPs  -> that account waits
--   * 30 failures from one IP for any emails  -> that IP waits
-- "Waits" = until the oldest of those failures is 15 minutes old. A
-- successful sign-in clears that email+IP pair's failures. Rows older than a
-- day are pruned on every failure.
--
-- Trade-off: someone who knows a staff email can keep that account waiting
-- for 15 minutes at a time (10 wrong passwords). That's an inconvenience;
-- an unlimited password guesser is a breach.
--
-- Safety: a new table and three functions; nothing existing changes. Only
-- the service role (the dashboard's server code) can touch them. Reversible
-- (drop them).
-- =====================================================================

create table public.signin_failures (
  id         bigint generated always as identity primary key,
  email_hash text        not null,
  ip         text        not null,
  at         timestamptz not null default now()
);

comment on table public.signin_failures is
  'Failed dashboard sign-ins (email as SHA-256 hex, caller IP), for the '
  'sign-in throttle. Pruned after a day. See 20261203120000_signin_throttle.';

create index signin_failures_email_at_idx on public.signin_failures (email_hash, at);
create index signin_failures_ip_at_idx    on public.signin_failures (ip, at);

-- RLS with no policies: only the service role (which bypasses RLS) gets in.
alter table public.signin_failures enable row level security;
revoke all on table public.signin_failures from anon, authenticated;

-- Seconds this email+IP must wait before another try (0 = go ahead).
create or replace function public.signin_wait_seconds(p_email_hash text, p_ip text)
returns integer
language sql
stable
set search_path = ''
as $$
  with recent as (
    select email_hash, ip, at
    from public.signin_failures
    where at > now() - interval '15 minutes'
  ),
  limits as (
    select min(at) as oldest, count(*) as n, 5 as cap from recent where email_hash = p_email_hash and ip = p_ip
    union all
    select min(at), count(*), 10 from recent where email_hash = p_email_hash
    union all
    select min(at), count(*), 30 from recent where ip = p_ip
  )
  select coalesce(max(
           ceil(extract(epoch from (oldest + interval '15 minutes' - now())))::integer
         ) filter (where n >= cap), 0)
  from limits;
$$;

create or replace function public.signin_failed(p_email_hash text, p_ip text)
returns void
language sql
set search_path = ''
as $$
  delete from public.signin_failures where at < now() - interval '1 day';
  insert into public.signin_failures (email_hash, ip) values (p_email_hash, p_ip);
$$;

create or replace function public.signin_succeeded(p_email_hash text, p_ip text)
returns void
language sql
set search_path = ''
as $$
  delete from public.signin_failures where email_hash = p_email_hash and ip = p_ip;
$$;

revoke execute on function public.signin_wait_seconds(text, text) from public, anon, authenticated;
revoke execute on function public.signin_failed(text, text)       from public, anon, authenticated;
revoke execute on function public.signin_succeeded(text, text)    from public, anon, authenticated;
grant  execute on function public.signin_wait_seconds(text, text) to service_role;
grant  execute on function public.signin_failed(text, text)       to service_role;
grant  execute on function public.signin_succeeded(text, text)    to service_role;
