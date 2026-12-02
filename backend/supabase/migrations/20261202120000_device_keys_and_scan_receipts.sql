-- =====================================================================
-- Per-device keys + scan receipts
-- =====================================================================
-- Problem:
--   Every device authenticates with one shared DEVICE_SHARED_SECRET, so the
--   server can't tell which device sent a request. And attendance keeps only
--   the time the DEVICE says a scan happened: nothing records when the server
--   received it or who sent it.
--
-- This migration (with the matching edge functions):
--   * devices.secret_hash / secret_set_at -- a device's own key, stored only
--     as the SHA-256 hex of the key. NULL = the device still uses the shared
--     secret. The edge functions identify a device by this hash; the
--     dashboard sets it (it shows the key once, never stores it).
--   * attendance.received_at -- when the server wrote the row (default
--     now()). Existing rows stay NULL: we don't know when they arrived.
--   * attendance.source_device_id -- the device that actually sent the scan,
--     when it authenticated with its own key. NULL = the shared secret (or a
--     mark-absent row). attendance.device_id is unchanged: it is still the
--     STUDENT's device, which is what the dashboard groups by.
--
-- Safety: additive, nullable columns. No behaviour changes until a device has
--   a key. Deleting a device clears source_device_id (ON DELETE SET NULL), so
--   the dashboard's device delete is unaffected. Reversible (drop the columns).
--
-- Apply BEFORE deploying the matching log-attendance, get-enrollment-job,
-- update-enrollment-job and firmware-latest (they select these columns).
-- =====================================================================

alter table public.devices
  add column secret_hash   text unique,
  add column secret_set_at timestamptz;

comment on column public.devices.secret_hash is
  'SHA-256 (hex) of this device''s own key. NULL = the device still uses the '
  'shared DEVICE_SHARED_SECRET. The key itself is never stored.';
comment on column public.devices.secret_set_at is
  'When the current key was set from the dashboard.';

-- Added without a default first, so existing rows stay NULL (an ADD COLUMN
-- ... DEFAULT now() would stamp every old row with this migration's time).
alter table public.attendance
  add column received_at      timestamptz,
  add column source_device_id uuid references public.devices(id) on delete set null;

alter table public.attendance
  alter column received_at set default now();

comment on column public.attendance.received_at is
  'When the server wrote this row. NULL for rows from before 20261202120000. '
  'date/time are the device''s own clock; the gap between the two is how late '
  'a scan was uploaded.';
comment on column public.attendance.source_device_id is
  'Device that sent the scan with its own key. NULL = shared secret, or a '
  'mark-absent row.';

create index attendance_source_device_received_idx
  on public.attendance (source_device_id, received_at);
