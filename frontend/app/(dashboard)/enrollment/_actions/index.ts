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
  // this slot (register-master / delete-master on it, or a clear-all) decides.
  const { data: history } = await supabase
    .from('enrollment_jobs')
    .select('command, fid, note')
    .eq('device_id', deviceId)
    .eq('status', 'completed')
    .or(`and(command.eq.register-master,fid.eq.${fid}),and(command.eq.delete-master,fid.eq.${fid}),command.eq.clearall`)
    .order('created_at', { ascending: false })
    .limit(1)
  const h = history?.[0]
  if (h && h.command === 'register-master') return `the master finger "${h.note ?? 'Master'}"`
  return null
}

export async function createEnrollmentJob(data: JobFormData): Promise<JobResult> {
  await requireRole('super_admin')
  const supabase = createAdminClient()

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
