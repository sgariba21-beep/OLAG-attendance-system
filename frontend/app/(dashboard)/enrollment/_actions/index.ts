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
  | { command: 'register'; device_id: string; student_id: string; finger_slot: 'fin1' | 'fin2'; fid: number }
  | { command: 'delete'; device_id: string; student_id: string; finger_slot: 'fin1' | 'fin2' }
  | { command: 'register-master'; device_id: string; fid: number; name: string }
  | { command: 'delete-master'; device_id: string; fid: number }

export async function createEnrollmentJob(data: JobFormData) {
  await requireRole('super_admin')
  const supabase = createAdminClient()

  const row: Record<string, unknown> = {
    device_id: data.device_id,
    command: data.command,
    status: 'pending',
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
