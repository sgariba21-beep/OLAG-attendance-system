-- =====================================================================
-- firmware bucket — private store for OTA firmware builds
-- =====================================================================
-- Purpose:
--   Devices used to look for OTA updates in this repo's GitHub releases.
--   The repo is private and devices ask GitHub anonymously, so every check
--   got a 404 and OTA never ran. Publishing the builds somewhere public
--   isn't an option: every build has DEVICE_SECRET compiled in, and anyone
--   holding it can post attendance.
--
--   Firmware >= 1.13.2 asks the firmware-latest edge function instead. It
--   checks x-device-secret like the other device functions, picks the
--   newest <system_type>-v<major>.<minor>.<patch>.bin in this bucket
--   (e.g. OLAG-v1.13.3.bin) and answers with a short-lived signed URL the
--   device downloads it from.
--
-- Safety: private bucket and no storage.objects policies, so only the
--   service role (the edge function, the Supabase dashboard) can read or
--   write it. Additive; reversible (empty and delete the bucket).
--
-- Apply BEFORE deploying firmware-latest.
-- =====================================================================

insert into storage.buckets (id, name, public, file_size_limit)
values (
  'firmware',
  'firmware',
  false,
  4194304  -- 4 MiB: more than any app partition on a 4 MB ESP32
)
on conflict (id) do nothing;
