-- =====================================================================
-- enrollment_jobs.allow_overwrite — sensor-slot overwrite approval
-- =====================================================================
-- Purpose:
--   Carry the operator's "yes, overwrite the occupied slot" decision all the
--   way to the device. Until now the firmware stored a new template into the
--   requested slot unconditionally -- silently replacing whoever was enrolled
--   there, with only a serial-log warning.
--
--   Firmware >= 1.7.0 probes the sensor itself (finger.loadModel) right
--   before enrolling and REFUSES to overwrite an occupied slot unless
--   allow_overwrite is true. The dashboard asks before queueing a job for a
--   slot our records show as taken, and sets this only when the operator
--   confirms (or ticks "Allow overwriting" for the case where records say
--   free but the sensor disagrees).
--
-- Safety: additive, NOT NULL default false -- every existing and future job
--   is "overwrite NOT approved" unless the dashboard explicitly sets it. Only
--   register / register-master use it. Reversible (drop column).
--
-- Apply BEFORE deploying the matching get-enrollment-job and dashboard.
-- =====================================================================

alter table public.enrollment_jobs
  add column allow_overwrite boolean not null default false;

comment on column public.enrollment_jobs.allow_overwrite is
  'Operator confirmed overwriting an already-occupied sensor slot '
  '(register / register-master only). The device refuses to store a template '
  'into an occupied slot unless this is true.';
