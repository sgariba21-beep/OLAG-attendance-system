'use server'

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/server'
import { requireRole } from '@/lib/supabase/dal'

export type StudentOption = {
  id: string
  fullname: string
  sid: string
  device_id: string
}

export async function getStudentsByDevice(deviceId: string): Promise<StudentOption[]> {
  await requireRole('super_admin')
  const supabase = createAdminClient()
  const { data } = await supabase
    .from('students')
    .select('id, fullname, sid, device_id')
    .eq('status', 'active')
    .eq('device_id', deviceId)
    .order('fullname')
  return (data ?? []) as StudentOption[]
}

export type JobFormData =
  | { command: 'clearall'; device_id: string }
  | { command: 'register'; device_id: string; student_id: string; finger_slot: 'fin1' | 'fin2'; fid: number; allowOverwrite?: boolean }
  | { command: 'delete'; device_id: string; student_id: string; finger_slot: 'fin1' | 'fin2' }
  | { command: 'register-master'; device_id: string; fid: number; name: string; allowOverwrite?: boolean }
  | { command: 'delete-master'; device_id: string; fid: number }

export type JobResult = {
  error: string | null
  /** Set (and nothing queued) when the slot is already taken and overwriting
   *  wasn't approved: who holds it. Re-submit with allowOverwrite to proceed. */
  conflict?: string
}

type SupabaseAdmin = ReturnType<typeof createAdminClient>

/**
 * Who, according to our records, already holds sensor slot `fid` on a device:
 * a student's finger, the master, or an enrollment still in flight. Null if
 * free. The device double-checks against the sensor itself before storing
 * (firmware >= 1.7.0), which also catches slots our records don't know about.
 */
async function slotHolder(supabase: SupabaseAdmin, deviceId: string, fid: number): Promise<string | null> {
  const { data: students } = await supabase
    .from('students')
    .select('fullname, fin1, fin2')
    .eq('device_id', deviceId)
    .or(`fin1.eq.${fid},fin2.eq.${fid}`)
  const s = students?.[0]
  if (s) return `${s.fullname} (${s.fin1 === fid ? 'Finger 1' : 'Finger 2'})`

  const { data: inFlight } = await supabase
    .from('enrollment_jobs')
    .select('command, note, student:student_id(fullname)')
    .eq('device_id', deviceId)
    .eq('fid', fid)
    .in('command', ['register', 'register-master'])
    .in('status', ['pending', 'in_progress'])
    .limit(1)
  const j = inFlight?.[0]
  if (j) {
    const who = j.command === 'register-master'
      ? `master "${j.note ?? 'Master'}"`
      : ((j.student as unknown as { fullname: string } | null)?.fullname ?? 'a student')
    return `a queued enrollment for ${who}`
  }

  // Masters live only in job history: the latest completed job that touched
  // this slot (register-master / delete-master on it, a student's register
  // that overwrote it, or a clear-all) decides.
  const { data: history } = await supabase
    .from('enrollment_jobs')
    .select('command, fid, note')
    .eq('device_id', deviceId)
    .eq('status', 'completed')
    .or(`and(command.eq.register-master,fid.eq.${fid}),and(command.eq.delete-master,fid.eq.${fid}),and(command.eq.register,fid.eq.${fid}),command.eq.clearall`)
    .order('created_at', { ascending: false })
    .limit(1)
  const h = history?.[0]
  if (h && h.command === 'register-master') return `the master finger "${h.note ?? 'Master'}"`
  return null
}

// Highest sensor slot the firmware uses (MAX_FID).
const MAX_FID = 127

/**
 * A sensor slot as the firmware numbers them: a whole number 1..MAX_FID.
 * Server action arguments come from the browser and TypeScript's `number` is
 * not checked at runtime, so anything else (a string carrying PostgREST filter
 * syntax into slotHolder's .or() strings, a fraction, 0) is refused here.
 */
function isSensorSlot(fid: unknown): fid is number {
  return typeof fid === 'number' && Number.isInteger(fid) && fid >= 1 && fid <= MAX_FID
}

/**
 * Every sensor slot on a device that something holds or is about to: a
 * student's finger (inactive students too -- their templates are still on the
 * sensor), a master (same job-history rule as slotHolder), or a register job
 * still queued or running.
 */
async function takenSlots(supabase: SupabaseAdmin, deviceId: string): Promise<Set<number>> {
  const [studentsRes, mastersRes, queuedRes] = await Promise.all([
    supabase
      .from('students')
      .select('fin1, fin2')
      .eq('device_id', deviceId)
      .or('fin1.gt.0,fin2.gt.0'),
    supabase
      .from('enrollment_jobs')
      .select('command, fid')
      .eq('device_id', deviceId)
      .in('command', ['register-master', 'delete-master', 'register', 'clearall'])
      .eq('status', 'completed')
      .order('created_at', { ascending: false }),
    supabase
      .from('enrollment_jobs')
      .select('fid')
      .eq('device_id', deviceId)
      .in('command', ['register', 'register-master'])
      .in('status', ['pending', 'in_progress'])
      .not('fid', 'is', null),
  ])

  const taken = new Set<number>()
  for (const s of studentsRes.data ?? []) {
    if (s.fin1 > 0) taken.add(s.fin1)
    if (s.fin2 > 0) taken.add(s.fin2)
  }
  // Newest first: a slot's latest master job decides it (a student's register
  // there means the master was overwritten -- the student is counted above);
  // a clear-all wiped every slot, so nothing older counts.
  const decided = new Set<number>()
  for (const job of mastersRes.data ?? []) {
    if (job.command === 'clearall') break
    if (job.fid === null || decided.has(job.fid)) continue
    decided.add(job.fid)
    if (job.command === 'register-master') taken.add(job.fid)
  }
  for (const job of queuedRes.data ?? []) taken.add(job.fid)
  return taken
}

/**
 * Up to `count` of the lowest free sensor slots on a device, lowest first, to
 * prefill the enrollment forms. Empty when every slot is taken. A suggestion
 * only: createEnrollmentJob and the device both still check the slot itself.
 */
export async function getFreeSlots(deviceId: string, count = 1): Promise<number[]> {
  await requireRole('super_admin')
  const taken = await takenSlots(createAdminClient(), deviceId)
  const free: number[] = []
  for (let fid = 1; fid <= MAX_FID && free.length < count; fid++) {
    if (!taken.has(fid)) free.push(fid)
  }
  return free
}

export async function createEnrollmentJob(data: JobFormData): Promise<JobResult> {
  await requireRole('super_admin')
  const supabase = createAdminClient()

  if ((data.command === 'register' || data.command === 'register-master' || data.command === 'delete-master') &&
      !isSensorSlot(data.fid)) {
    return { error: `Sensor slot must be a whole number from 1 to ${MAX_FID}.` }
  }

  const row: Record<string, unknown> = {
    device_id: data.device_id,
    command: data.command,
    status: 'pending',
  }

  // Enrolling into a slot that already holds a fingerprint silently replaces
  // that person's finger. Ask first; the device refuses an occupied slot
  // unless allow_overwrite is set.
  if (data.command === 'register' || data.command === 'register-master') {
    if (data.allowOverwrite) {
      row.allow_overwrite = true
    } else {
      const holder = await slotHolder(supabase, data.device_id, data.fid)
      if (holder) return { error: null, conflict: `Sensor slot ${data.fid} is already used by ${holder}.` }
    }
  }

  if (data.command === 'register') {
    row.student_id = data.student_id
    row.finger_slot = data.finger_slot
    row.fid = data.fid
  } else if (data.command === 'delete') {
    row.student_id = data.student_id
    row.finger_slot = data.finger_slot
    // Record which sensor slot this finger is in. Both of a student's fingers
    // share one ID on the device, so without the slot the device can't tell
    // Finger 1 from Finger 2 (it used to delete whichever it found first).
    // get-enrollment-job sends it as delete_fid; the device only deletes it
    // if its own map says that slot belongs to this student.
    const { data: student } = await supabase
      .from('students')
      .select('fin1, fin2')
      .eq('id', data.student_id)
      .maybeSingle()
    const slot = student ? (data.finger_slot === 'fin1' ? student.fin1 : student.fin2) : 0
    if (slot > 0) row.fid = slot
  } else if (data.command === 'register-master') {
    row.fid = data.fid
    // Store the master name in note so the firmware can write it into the local fid_map
    row.note = data.name.trim()
  } else if (data.command === 'delete-master') {
    row.fid = data.fid
  }

  const { error } = await supabase.from('enrollment_jobs').insert(row)

  if (error) return { error: error.message }

  revalidatePath('/enrollment')
  return { error: null }
}
