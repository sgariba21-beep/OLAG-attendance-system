-- =====================================================================
-- enrollment_jobs — dispatch tracking + stuck-job self-healing
-- =====================================================================
-- Problem:
--   get-enrollment-job flips a job pending -> in_progress when it hands it to
--   a device, and nothing ever moves it out of in_progress again unless the
--   device's single update-enrollment-job POST lands. That POST used to be
--   fire-and-forget, so one lost report (flaky TLS, a reboot between
--   storeModel() and the POST) stranded the job at in_progress forever --
--   even though the student could already scan.
--
-- Fix (this migration + get-enrollment-job / update-enrollment-job, and
-- firmware >= 1.5.0 which retries failed reports from flash):
--   * dispatched_at / attempts -- get-enrollment-job RE-DELIVERS a job that
--     has sat in_progress past a timeout, and gives up (status failed) after a
--     bounded number of tries.
--   * last_error -- why a job failed, shown on the enrollment page. Kept out
--     of `note`, which carries the master's name for register-master jobs.
--   * enrollment_jobs_status_guard -- completed / failed are terminal. A late
--     or duplicate report can never pull a finished job backwards.
--
-- Safety: additive columns with neutral defaults (existing rows read as
--   attempts = 0, dispatched_at / last_error NULL). The trigger only blocks a
--   status change OUT of a terminal state; every current code path either
--   creates a pending row or moves pending/in_progress forward. Reversible.
--
-- Apply BEFORE deploying the matching get-enrollment-job (it selects these
-- columns).
-- =====================================================================

alter table public.enrollment_jobs
  add column dispatched_at timestamptz,
  add column attempts      smallint not null default 0,
  add column last_error    text;

comment on column public.enrollment_jobs.dispatched_at is
  'When get-enrollment-job last handed this job to the device. Used to detect '
  'a job stuck in_progress (lost completion report) and re-deliver it.';
comment on column public.enrollment_jobs.attempts is
  'How many times get-enrollment-job has dispatched this job. Capped: past the '
  'cap the job is failed with last_error instead of being retried forever.';
comment on column public.enrollment_jobs.last_error is
  'Most recent failure reason (the device''s failure note, or "exceeded max '
  'dispatch attempts"). Shown on the enrollment page.';

-- completed / failed are terminal: keep the status, but let the other columns
-- (fid / last_error) still update so a late report isn't lost entirely.
create or replace function public.enrollment_jobs_status_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status in ('completed', 'failed')
     and new.status is distinct from old.status then
    new.status := old.status;
  end if;
  return new;
end;
$$;

create trigger enrollment_jobs_status_guard
  before update on public.enrollment_jobs
  for each row
  execute function public.enrollment_jobs_status_guard();
