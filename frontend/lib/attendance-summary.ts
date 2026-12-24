import type { AcademicTerm, Device } from './types'

// The Attendance page's Summary and By student totals. Added up on the server:
// a term is tens of thousands of records, far too many to send to the browser.

export type SummaryRecord = {
  status: 'present' | 'absent'
  sid: string
  academic_id: string | null
  device_id: string | null
}

export type SummaryRow = {
  key: string
  classLabel: string
  term: string
  year: string
  present: number
  absent: number
  total: number
}

export type StudentSummaryRow = {
  key: string
  studentId: string
  fullname: string
  sid: string
  present: number
  absent: number
  total: number
}

function add(row: { present: number; absent: number; total: number }, status: SummaryRecord['status']) {
  row.total++
  if (status === 'present') row.present++
  else row.absent++
}

/** One row per class, term and year. */
export function buildSummary(
  records: SummaryRecord[],
  devices: Device[],
  academic: Pick<AcademicTerm, 'id' | 'term' | 'year'>[],
): SummaryRow[] {
  const deviceById = new Map(devices.map((d) => [d.id, d]))
  const termById = new Map(academic.map((a) => [a.id, a]))
  const map = new Map<string, SummaryRow>()

  for (const r of records) {
    const t = r.academic_id ? termById.get(r.academic_id) : undefined
    const d = r.device_id ? deviceById.get(r.device_id) : undefined
    const term = t?.term ?? '—'
    const year = t?.year ?? '—'
    const classLabel = d ? `${d.form} ${d.class}` : '—'
    const key = `${classLabel}||${term}||${year}`

    let row = map.get(key)
    if (!row) map.set(key, (row = { key, classLabel, term, year, present: 0, absent: 0, total: 0 }))
    add(row, r.status)
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.year !== b.year) return b.year.localeCompare(a.year)
    if (a.term !== b.term) return a.term.localeCompare(b.term)
    return a.classLabel.localeCompare(b.classLabel)
  })
}

/** One row per student. */
export function buildStudentSummary(
  records: SummaryRecord[],
  students: { id: string; sid: string; fullname: string }[],
): StudentSummaryRow[] {
  const studentById = new Map(students.map((s) => [s.id, s]))
  const map = new Map<string, StudentSummaryRow>()

  for (const r of records) {
    let row = map.get(r.sid)
    if (!row) {
      const s = studentById.get(r.sid)
      if (!s) continue
      row = { key: s.id, studentId: s.id, fullname: s.fullname, sid: s.sid, present: 0, absent: 0, total: 0 }
      map.set(r.sid, row)
    }
    add(row, r.status)
  }

  return Array.from(map.values()).sort((a, b) => a.fullname.localeCompare(b.fullname))
}
