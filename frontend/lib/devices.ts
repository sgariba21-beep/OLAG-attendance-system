/** A device's name as the Devices page shows it ("Displays as"), e.g. "2 Science 1". */
export function deviceLabel(device: { form: string; class: string }) {
  return `${device.form} ${device.class}`
}

/**
 * The second confirmation of a cascade delete: what was typed must be the
 * device's name. Case and extra spaces don't matter; the point is that the
 * person reads the name and types it, not that they type it perfectly.
 */
export function confirmsDevice(typed: string, device: { form: string; class: string }) {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
  return norm(typed) === norm(deviceLabel(device))
}
