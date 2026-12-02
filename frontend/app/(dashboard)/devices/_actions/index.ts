'use server'

import { createHash, randomBytes } from 'crypto'
import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/server'
import { requireRole } from '@/lib/supabase/dal'
import { confirmsDevice, deviceLabel, keyFingerprint } from '@/lib/devices'

export type DeviceFormData = {
  form: string
  class: string
}

export async function createDevice(data: DeviceFormData) {
  await requireRole('super_admin')
  const supabase = createAdminClient()

  const { error } = await supabase.from('devices').insert({
    form: data.form.trim(),
    class: data.class.trim(),
  })

  if (error) {
    if (error.code === '23505') return { error: 'A device with that form and class already exists.' }
    return { error: error.message }
  }

  revalidatePath('/devices')
  return { error: null }
}

export async function updateDevice(id: string, data: DeviceFormData) {
  await requireRole('super_admin')
  const supabase = createAdminClient()

  const { error } = await supabase
    .from('devices')
    .update({ form: data.form.trim(), class: data.class.trim() })
    .eq('id', id)

  if (error) {
    if (error.code === '23505') return { error: 'A device with that form and class already exists.' }
    return { error: error.message }
  }

  revalidatePath('/devices')
  return { error: null }
}

// ─── Device keys ─────────────────────────────────────────────────────────────
//
// A device's own key replaces the shared DEVICE_SHARED_SECRET for that device
// (see backend/supabase/functions/_shared/auth.ts). Only the SHA-256 of the
// key is stored, in devices.secret_hash; the key itself is returned ONCE, to
// be typed into the device over USB serial (SETKEY), and never again.
//
// The moment a key is set, the edge functions stop accepting the shared
// secret for this device: until SETKEY is done on it, its scans are refused
// with 401 and wait in its queue (the OLED shows AUTH FAIL). Nothing is lost.

export type DeviceKeyResult =
  | { error: string; key?: undefined; fingerprint?: undefined }
  | { error: null; key: string; fingerprint: string }

/** Creates (or replaces) a device's own key. Returns the key once. */
export async function createDeviceKey(id: string): Promise<DeviceKeyResult> {
  await requireRole('super_admin')
  const supabase = createAdminClient()

  // 32 random bytes as 64 hex characters: what the firmware's SETKEY takes
  // and sends back as x-device-secret. The stored hash is of that hex text.
  const key = randomBytes(32).toString('hex')
  const hash = createHash('sha256').update(key).digest('hex')

  const { data, error } = await supabase
    .from('devices')
    .update({ secret_hash: hash, secret_set_at: new Date().toISOString() })
    .eq('id', id)
    .select('id')
    .maybeSingle()

  if (error) return { error: 'Could not save the key. Nothing was changed on the device.' }
  if (!data) return { error: 'Device not found.' }

  revalidatePath('/devices')
  return { error: null, key, fingerprint: keyFingerprint(hash) }
}

/** Removes a device's own key: it goes back to the shared secret (while that is still accepted). */
export async function removeDeviceKey(id: string): Promise<{ error: string | null }> {
  await requireRole('super_admin')
  const supabase = createAdminClient()

  const { data, error } = await supabase
    .from('devices')
    .update({ secret_hash: null, secret_set_at: null })
    .eq('id', id)
    .select('id')
    .maybeSingle()

  if (error) return { error: 'Could not remove the key.' }
  if (!data) return { error: 'Device not found.' }

  revalidatePath('/devices')
  return { error: null }
}

/** Deletes a device that nothing links to. `linked` is true when the database refused because something does. */
export async function deleteDevice(id: string) {
  await requireRole('super_admin')
  const supabase = createAdminClient()

  const { error } = await supabase.from('devices').delete().eq('id', id)

  if (error) {
    // Every key into devices is ON DELETE RESTRICT, which Postgres reports as
    // restrict_violation (23001), not foreign_key_violation (23503).
    if (error.code === '23001' || error.code === '23503') {
      return { error: 'Students, attendance records or enrollment jobs are linked to this device.', linked: true }
    }
    return { error: error.message, linked: false }
  }

  revalidatePath('/devices')
  return { error: null, linked: false }
}

// ─── Cascade delete ──────────────────────────────────────────────────────────
//
// students, attendance and enrollment_jobs all reference devices with
// ON DELETE RESTRICT, and attendance / enrollment_jobs reference students the
// same way, so a device with anything linked can only go once those rows have.
// What goes with it:
//   * the students assigned to the device,
//   * every attendance record and enrollment job of those students (on any
//     device: a student can't be deleted while one remains),
//   * the device's own enrollment jobs.
// Attendance taken on this device by students who have since moved to another
// class (promotion) is NOT theirs to lose: it is kept, with device_id cleared.
//
// The steps run one after another (PostgREST has no transactions). Each one
// only deletes what still points at this device, so if a step fails, running
// the delete again picks up where it stopped.

type Admin = ReturnType<typeof createAdminClient>

export type DeviceLinks = {
  /** Students assigned to the device. Deleted. */
  students: number
  /** Attendance records of those students, on any device. Deleted. */
  attendance: number
  /** The device's enrollment jobs, plus those students' jobs on other devices. Deleted. */
  enrollmentJobs: number
  /** Attendance taken on this device by students now in another class. Kept, unlinked from the device. */
  otherAttendance: number
}

/** .in() filters travel in the request URL; keep each id list short. */
function inChunks<T>(items: T[], size = 100): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** Ids of every student assigned to the device. Paged: the API returns at most 1000 rows per request. */
async function studentIdsOf(supabase: Admin, deviceId: string): Promise<string[]> {
  const PAGE = 1000
  const ids: string[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('students')
      .select('id')
      .eq('device_id', deviceId)
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    ids.push(...data.map((s: { id: string }) => s.id))
    if (data.length < PAGE) return ids
  }
}

async function findDevice(supabase: Admin, id: string) {
  const { data, error } = await supabase.from('devices').select('id, form, class').eq('id', id).maybeSingle()
  if (error) throw new Error(error.message)
  return data as { id: string; form: string; class: string } | null
}

async function countLinks(supabase: Admin, deviceId: string, studentIds: string[]): Promise<DeviceLinks> {
  const count = async (q: PromiseLike<{ count: number | null; error: { message: string } | null }>) => {
    const { count, error } = await q
    if (error) throw new Error(error.message)
    return count ?? 0
  }
  const head = { count: 'exact', head: true } as const

  let attendance = 0
  let ownOnDevice = 0
  let jobsElsewhere = 0
  for (const ids of inChunks(studentIds)) {
    attendance += await count(supabase.from('attendance').select('id', head).in('sid', ids))
    ownOnDevice += await count(supabase.from('attendance').select('id', head).in('sid', ids).eq('device_id', deviceId))
    jobsElsewhere += await count(supabase.from('enrollment_jobs').select('id', head).in('student_id', ids).neq('device_id', deviceId))
  }
  const onDevice = await count(supabase.from('attendance').select('id', head).eq('device_id', deviceId))
  const jobsOnDevice = await count(supabase.from('enrollment_jobs').select('id', head).eq('device_id', deviceId))

  return {
    students: studentIds.length,
    attendance,
    enrollmentJobs: jobsOnDevice + jobsElsewhere,
    otherAttendance: onDevice - ownOnDevice,
  }
}

/** What a cascade delete of this device would remove (and keep). Shown before the first confirmation. */
export async function getDeviceLinks(id: string): Promise<{ error: string | null; links: DeviceLinks | null }> {
  await requireRole('super_admin')
  const supabase = createAdminClient()
  try {
    if (!(await findDevice(supabase, id))) return { error: 'This device no longer exists.', links: null }
    return { error: null, links: await countLinks(supabase, id, await studentIdsOf(supabase, id)) }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), links: null }
  }
}

/**
 * Deletes the device and everything linked to it (see above). `confirmation`
 * is what the person typed at the second confirmation; it must be the
 * device's name, checked here as well as in the dialog.
 */
export async function deleteDeviceCascade(
  id: string,
  confirmation: string,
): Promise<{ error: string | null; deleted: DeviceLinks | null }> {
  await requireRole('super_admin')
  const supabase = createAdminClient()

  let device
  try {
    device = await findDevice(supabase, id)
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), deleted: null }
  }
  if (!device) return { error: 'This device no longer exists.', deleted: null }
  if (!confirmsDevice(confirmation, device)) {
    return { error: `Type ${deviceLabel(device)} to confirm.`, deleted: null }
  }

  const deleted: DeviceLinks = { students: 0, attendance: 0, enrollmentJobs: 0, otherAttendance: 0 }
  const run = async (q: PromiseLike<{ count: number | null; error: { message: string } | null }>) => {
    const { count, error } = await q
    if (error) throw new Error(error.message)
    return count ?? 0
  }

  try {
    const studentIds = await studentIdsOf(supabase, id)

    // 1. The device's students' attendance, wherever it was taken.
    for (const ids of inChunks(studentIds)) {
      deleted.attendance += await run(supabase.from('attendance').delete({ count: 'exact' }).in('sid', ids))
    }
    // 2. What's left on this device belongs to students in other classes: keep it, unlinked.
    deleted.otherAttendance = await run(
      supabase.from('attendance').update({ device_id: null }, { count: 'exact' }).eq('device_id', id),
    )
    // 3. Enrollment jobs: the students' (on any device), then the rest of the device's.
    for (const ids of inChunks(studentIds)) {
      deleted.enrollmentJobs += await run(supabase.from('enrollment_jobs').delete({ count: 'exact' }).in('student_id', ids))
    }
    deleted.enrollmentJobs += await run(supabase.from('enrollment_jobs').delete({ count: 'exact' }).eq('device_id', id))
    // 4. The students, then the device.
    deleted.students = await run(supabase.from('students').delete({ count: 'exact' }).eq('device_id', id))
    await run(supabase.from('devices').delete({ count: 'exact' }).eq('id', id))
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    revalidateAfterCascade()
    return {
      error: `The delete stopped part-way (${reason}). Some linked data may already be gone; the device is still here. Delete it again to finish.`,
      deleted: null,
    }
  }

  revalidateAfterCascade()
  return { error: null, deleted }
}

function revalidateAfterCascade() {
  revalidatePath('/devices')
  revalidatePath('/students')
  revalidatePath('/attendance')
  revalidatePath('/enrollment')
}
