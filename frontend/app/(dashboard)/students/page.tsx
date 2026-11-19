import { createAdminClient } from '@/lib/supabase/server'
import { requireRole } from '@/lib/supabase/dal'
import { StudentsView } from './_components/students-view'
import { RealtimeRefresh } from '@/components/realtime-refresh'
import type { Device } from '@/lib/types'

export default async function StudentsPage() {
  const { role, assignedClass } = await requireRole('super_admin', 'admin', 'teacher')
  const supabase = createAdminClient()

  const [allStudents, devicesRes] = await Promise.all([
    fetchAllStudents(supabase),
    supabase
      .from('devices')
      .select('id, form, class')
      .order('form')
      .order('class'),
  ])

  const allDevices = (devicesRes.data ?? []) as Device[]

  // Teachers only see students from their assigned class
  const visibleStudents = role === 'teacher'
    ? (() => {
        const teacherDevice = assignedClass
          ? allDevices.find((d) => `Form ${d.form} ${d.class}` === assignedClass)
          : null
        return teacherDevice
          ? allStudents.filter((s) => s.device_id === teacherDevice.id)
          : []
      })()
    : allStudents

  return (
    <>
      <RealtimeRefresh />
      <StudentsView
        students={visibleStudents}
        devices={allDevices}
        role={role}
      />
    </>
  )
}

/**
 * Every student, a page at a time: the API returns at most 1000 rows per
 * request (max_rows), and a bulk import can take a school past that.
 */
async function fetchAllStudents(supabase: ReturnType<typeof createAdminClient>): Promise<StudentWithDevice[]> {
  const PAGE = 1000
  const all: StudentWithDevice[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('students')
      .select('id, sid, fullname, form, fin1, fin2, status, device_id, created_at, device:device_id(id, form, class)')
      .order('fullname')
      .order('id') // tie-break, so pages don't overlap or skip students with the same name
      .range(from, from + PAGE - 1)
    if (error || !data) return all
    all.push(...(data as unknown as StudentWithDevice[]))
    if (data.length < PAGE) return all
  }
}

export type StudentWithDevice = {
  id: string
  sid: string
  fullname: string
  form: string
  fin1: number
  fin2: number
  status: 'active' | 'inactive'
  created_at: string
  device_id: string
  device: { id: string; form: string; class: string } | null
}
