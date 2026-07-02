#pragma once
// Copy this file to secrets.h and fill in the real value.
// secrets.h is gitignored — never commit the real device secret.
//
// Must match DEVICE_SHARED_SECRET set as a Supabase edge function secret
// (local: supabase/functions/.env, cloud: `supabase secrets set DEVICE_SHARED_SECRET=...`).
#define DEVICE_SECRET "REPLACE_WITH_GENERATED_SECRET"
