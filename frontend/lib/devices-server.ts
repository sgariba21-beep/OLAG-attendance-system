import 'server-only'
import { createHmac } from 'crypto'

/**
 * A device's setup-portal Wi-Fi password (firmware >= 1.15.0), computed from
 * devices.secret_hash exactly as the firmware computes it from its key
 * (setupPortalPassword() in the .ino): HMAC-SHA256 with the key's SHA-256
 * (lowercase hex text) as the HMAC key and "olag-setup-portal-v1" as the
 * message; the first 10 bytes, each mapped onto an alphabet without
 * look-alike characters. Change both together or they stop matching.
 *
 * Server-only: only the super-admin Devices page shows it.
 */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789' // 31 characters, no i/l/o/0/1
const LENGTH = 10

export function setupPortalPassword(secretHash: string): string {
  const mac = createHmac('sha256', secretHash).update('olag-setup-portal-v1').digest()
  let password = ''
  for (let i = 0; i < LENGTH; i++) password += ALPHABET[mac[i] % ALPHABET.length]
  return password
}
