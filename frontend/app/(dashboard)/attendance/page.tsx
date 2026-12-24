import { createAdminClient } from '@/lib/supabase/server'
import { requireRole } from '@/lib/supabase/dal'
import { AttendanceView } from './_components/attendance-view'
import { RealtimeRefresh } from '@/components/realtime-refresh'
import { fetchAllRows } from '@/lib/supabase/fetch-all'
import { buildStudentSummary, buildSummary, type SummaryRecord } from '@/lib/attendance-summary'
import type { AttendanceRecord, Device, AcademicTerm } from '@/lib/types'

const PAGE_SIZE = 50

type StudentRow = {
  id: string
  sid: string
  fullname: string
  form: string
  device_id: string
  status: 'active' | 'inactive'
}

export default async function AttendancePage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const { role, assignedClass } = await requireRole('super_admin', 'admin', 'teacher')

  const params = await searchParams
  const fromDate = typeof params.from === 'string' ? params.from : undefined
  const toDate = typeof params.to === 'string' ? params.to : undefined
  const termId = typeof params.term === 'string' ? params.term : undefined
  const status = params.status === 'present' || params.status === 'absent' ? params.status : undefined
  const studentIds = typeof params.students === 'string'
    ? params.students.split(',').filter(Boolean)
    : []
  const deviceIds = typeof params.classes === 'string'
    ? params.classes.split(',').filter(Boolean)
    : []
  const page = typeof params.page === 'string' ? Math.max(1, parseInt(params.page, 10)) : 1
  const offset = (page - 1) * PAGE_SIZE

  const supabase = createAdminClient()

  const [studentRows, devicesRes, academicRes] = await Promise.all([
    // Inactive students too: their past attendance still counts in the totals.
    fetchAllRows<StudentRow>((from, to) =>
      supabase
        .from('students')
        .select('id, sid, fullname, form, device_id, status', { count: 'exact' })
        .order('fullname')
        .order('id')
        .range(from, to)
    ),
    supabase
      .from('devices')
      .select('id, form, class')
      .order('form')
      .order('class'),
    supabase
      .from('academic')
      .select('id, term, year, status')
      .order('year', { ascending: false })
      .order('term', { ascending: false }),
  ])

  // Teachers are locked to their assigned class; URL params are ignored for device filtering
  const allDevices = (devicesRes.data ?? []) as Device[]
  let effectiveDeviceIds = deviceIds
  if (role === 'teacher') {
    const teacherDevice = assignedClass
      ? allDevices.find((d) => `Form ${d.form} ${d.class}` === assignedClass)
      : null
    effectiveDeviceIds = teacherDevice ? [teacherDevice.id] : ['__no_match__']
  }

  let query = supabase
    .from('attendance')
    .select(`
      id, date, time, status, scan_id,
      student:sid(id, fullname, sid),
      academic:academic_id(id, term, year),
      device:device_id(id, form, class)
    `, { count: 'exact' })
    .order('date', { ascending: false })
    .order('time', { ascending: false })
    .range(offset, offset + PAGE_SIZE - 1)

  if (fromDate) query = query.gte('date', fromDate)
  if (toDate) query = query.lte('date', toDate)
  if (termId) query = query.eq('academic_id', termId)
  if (status) query = query.eq('status', status)
  if (studentIds.length > 0) query = query.in('sid', studentIds)
  if (effectiveDeviceIds.length > 0) query = query.in('device_id', effectiveDeviceIds)

  // Same filters, every matching record rather than the current page of 50: the
  // Summary and By student tabs need complete totals. Null if that failed.
  const summaryPage = (from: number, to: number) => {
    let q = supabase
      .from('attendance')
      .select('status, sid, academic_id, device_id', { count: 'exact' })
      .order('id')
      .range(from, to)
    if (fromDate) q = q.gte('date', fromDate)
    if (toDate) q = q.lte('date', toDate)
    if (termId) q = q.eq('academic_id', termId)
    if (status) q = q.eq('status', status)
    if (studentIds.length > 0) q = q.in('sid', studentIds)
    if (effectiveDeviceIds.length > 0) q = q.in('device_id', effectiveDeviceIds)
    return q
  }

  const [{ data: records, count }, summaryRecords] = await Promise.all([
    query,
    effectiveDeviceIds[0] === '__no_match__' ? [] : fetchAllRows<SummaryRecord>(summaryPage),
  ])
  const academic = (academicRes.data ?? []) as AcademicTerm[]
  const totalsReady = summaryRecords && studentRows && !devicesRes.error && !academicRes.error

  // Teachers only see students from their class: none at all when they have no
  // class, or it doesn't match one ('__no_match__' is no student's device).
  const allStudents = (studentRows ?? [])
    .filter((s) => s.status === 'active')
    .map(({ id, sid, fullname, form, device_id }) => ({ id, sid, fullname, form, device_id }))
  const visibleStudents = role === 'teacher'
    ? allStudents.filter((s) => s.device_id === effectiveDeviceIds[0])
    : allStudents

  return (
    <>
      <RealtimeRefresh />
      <AttendanceView
        records={(records ?? []) as unknown as AttendanceRecord[]}
        summary={totalsReady ? buildSummary(summaryRecords, allDevices, academic) : null}
        studentSummary={totalsReady ? buildStudentSummary(summaryRecords, studentRows) : null}
        students={visibleStudents}
        devices={allDevices}
        academic={academic}
        filters={{ fromDate, toDate, termId, status, studentIds, deviceIds }}
        page={page}
        pageSize={PAGE_SIZE}
        totalCount={count ?? 0}
        role={role}
        assignedClass={assignedClass}
      />
    </>
  )
}
