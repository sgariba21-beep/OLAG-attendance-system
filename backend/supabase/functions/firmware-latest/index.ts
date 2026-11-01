import { createClient } from "jsr:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

// Firmware builds live in the private `firmware` Storage bucket, one file per
// release, named <system_type>-v<major>.<minor>.<patch>.bin (OLAG-v1.13.3.bin).
// The bucket is private because every build carries DEVICE_SECRET.
// See 20261101120000_firmware_bucket.
const BUCKET = "firmware";
const RELEASE_NAME = /^([A-Za-z0-9_]+)-v(\d+)\.(\d+)\.(\d+)\.bin$/;
// The device starts the download right after this answer, so the link only
// has to outlive that request, not the whole download.
const SIGNED_URL_TTL_SECONDS = 10 * 60;

const compareVersions = (a: number[], b: number[]) =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

Deno.serve(async (req: Request) => {
  try {
    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    // Authenticate the device — every ESP32 must send the shared secret as X-Device-Secret.
    if (req.headers.get("x-device-secret") !== Deno.env.get("DEVICE_SHARED_SECRET")) {
      return json({ error: "Unauthorized" }, 401);
    }

    let parsed;
    try {
      parsed = await req.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    // The device also sends its own `version`; it decides for itself whether
    // the answer is newer (and never downgrades), so it isn't used here.
    const { system_type } = parsed;
    if (!system_type) {
      return json({ error: "Missing system_type" }, 400);
    }

    const { data: files, error: listError } = await supabase.storage
      .from(BUCKET)
      .list("", { limit: 1000 });

    if (listError) {
      return json({ error: `Failed to list firmware: ${listError.message}` }, 500);
    }

    // Newest build for this variant. Anything not named like a release
    // (folders, notes, a misnamed upload) is ignored.
    let latest: { name: string; version: number[]; size: number | null } | null = null;
    for (const file of files ?? []) {
      const m = RELEASE_NAME.exec(file.name);
      if (!m || m[1] !== system_type) continue;
      const version = [Number(m[2]), Number(m[3]), Number(m[4])];
      if (!latest || compareVersions(version, latest.version) > 0) {
        latest = { name: file.name, version, size: file.metadata?.size ?? null };
      }
    }

    if (!latest) {
      return json({ tag_name: null }, 200);
    }

    const { data: signed, error: signError } = await supabase.storage
      .from(BUCKET)
      .createSignedUrl(latest.name, SIGNED_URL_TTL_SECONDS);

    if (signError || !signed) {
      return json({ error: `Failed to sign download URL: ${signError?.message ?? "no URL"}` }, 500);
    }

    return json(
      {
        tag_name: latest.name.slice(0, -".bin".length),
        url: signed.signedUrl,
        size: latest.size,
      },
      200
    );
  } catch (e) {
    return json({ error: `Internal error: ${e instanceof Error ? e.message : String(e)}` }, 500);
  }
});
