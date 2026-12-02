import { createClient } from "jsr:@supabase/supabase-js@2";
import { json, serverError } from "../_shared/http.ts";
import { authenticateDevice } from "../_shared/auth.ts";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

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

    // Authenticate the device: its own key, or the shared secret. Either may
    // update -- a build is the same for every device. See _shared/auth.ts.
    if (!(await authenticateDevice(req, supabase))) {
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
      return serverError("list firmware", listError);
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
      return serverError("sign download URL", signError ?? "no URL");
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
    return serverError("firmware-latest", e);
  }
});
