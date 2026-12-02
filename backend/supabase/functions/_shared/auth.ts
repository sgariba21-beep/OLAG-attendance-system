import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";

// Caller authentication shared by the device-facing functions and mark-absent.
// See 20261202120000_device_keys_and_scan_receipts.

export type AuthedDevice = { id: string; form: string; class: string };

/**
 * Who sent a device request:
 *   - "device": a device with its OWN key (devices.secret_hash matches). We
 *     know exactly which device it is.
 *   - "legacy": the old shared DEVICE_SHARED_SECRET. It can't say which device
 *     sent it, so callers only let it act for devices that have no key yet.
 *     Removing the DEVICE_SHARED_SECRET env var turns this path off.
 */
export type DeviceAuth =
  | { kind: "device"; device: AuthedDevice }
  | { kind: "legacy" };

const encoder = new TextEncoder();

/** SHA-256 of a string, as lowercase hex (the format devices.secret_hash uses). */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Does `presented` equal `expected`? Both are hashed first and the hashes are
 * compared in constant time, so the time taken doesn't depend on how many
 * leading characters were right (`!==` stops at the first difference).
 */
export async function secretMatches(presented: string | null, expected: string | undefined): Promise<boolean> {
  if (!presented || !expected) return false;
  const [a, b] = await Promise.all([sha256Hex(presented), sha256Hex(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Identify the device behind a request's x-device-secret header.
 * Returns null when the header matches nothing (the caller answers 401).
 * Throws if the lookup itself fails, so the caller answers 500 and the device
 * keeps its payload for a retry -- a database hiccup must not look like a
 * wrong key.
 */
export async function authenticateDevice(req: Request, supabase: SupabaseClient): Promise<DeviceAuth | null> {
  const presented = req.headers.get("x-device-secret");
  if (!presented) return null;

  const { data: device, error } = await supabase
    .from("devices")
    .select("id, form, class")
    .eq("secret_hash", await sha256Hex(presented))
    .maybeSingle();
  if (error) throw new Error(`device lookup failed: ${error.message}`);
  if (device) return { kind: "device", device: device as AuthedDevice };

  if (await secretMatches(presented, Deno.env.get("DEVICE_SHARED_SECRET"))) {
    return { kind: "legacy" };
  }
  return null;
}
