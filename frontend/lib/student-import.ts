/**
 * Bulk student import: the column contract and the row checks.
 *
 * Shared by the import dialog (which matches the file's header row before
 * anything is sent) and the server actions (which check every row again
 * against the database before inserting). Pure: no DOM, no Supabase.
 */

import type { Device } from '@/lib/types'

export const IMPORT_COLUMNS = [
  {
    key: 'fullname',
    name: 'Full name',
    description: "The student's full name",
    example: 'Ama Mensah',
  },
  {
    key: 'sid',
    name: 'School ID',
    description: 'Unique to each student',
    example: 'L186',
  },
  {
    key: 'form',
    name: 'Form',
    description: 'Year level, as on the Devices page',
    example: '3',
  },
  {
    key: 'class',
    name: 'Class',
    description: 'Class name, as on the Devices page',
    example: 'Science 1',
  },
] as const

export type ImportColumnKey = (typeof IMPORT_COLUMNS)[number]['key']

/** Data rows per file (the header row not counted). */
export const IMPORT_MAX_ROWS = 2000
export const IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024
export const FULLNAME_MAX_LENGTH = 120
export const SID_MAX_LENGTH = 40

/** One data row as read from the file. `row` is its row number in the spreadsheet. */
export type ImportRow = {
  row: number
} & Record<ImportColumnKey, string>

/** How header cells are compared: case, spaces and punctuation don't count ("FULL NAME", "Full_name"). */
function headerKey(cell: string): string {
  return cell.toLowerCase().replace(/[^a-z0-9]/g, '')
}

export type HeaderMatch =
  | { ok: true; indexes: Record<ImportColumnKey, number>; ignored: string[] }
  | { ok: false; missing: string[]; duplicated: string[]; found: string[] }

/** Match the file's header row against the required columns. */
export function matchHeaders(header: string[]): HeaderMatch {
  const found = header.map((h) => h.trim()).filter((h) => h.length > 0)
  const indexes: Partial<Record<ImportColumnKey, number>> = {}
  const duplicated: string[] = []
  const ignored: string[] = []

  header.forEach((cell, i) => {
    const key = headerKey(cell)
    if (!key) return
    const column = IMPORT_COLUMNS.find((c) => headerKey(c.name) === key)
    if (!column) { ignored.push(cell.trim()); return }
    if (indexes[column.key] !== undefined) {
      if (!duplicated.includes(column.name)) duplicated.push(column.name)
      return
    }
    indexes[column.key] = i
  })

  const missing = IMPORT_COLUMNS.filter((c) => indexes[c.key] === undefined).map((c) => c.name)
  if (missing.length > 0 || duplicated.length > 0) {
    return { ok: false, missing, duplicated, found }
  }
  return { ok: true, indexes: indexes as Record<ImportColumnKey, number>, ignored }
}

/** Trim and collapse runs of whitespace (names pasted from other systems often carry doubles). */
export function tidy(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** "Form 3", "form 3" and "3" all mean form 3. */
export function normalizeForm(value: string): string {
  return tidy(value).replace(/^form\s*/i, '').toLowerCase()
}

function deviceKey(form: string, cls: string): string {
  return `${normalizeForm(form)}|${tidy(cls).toLowerCase()}`
}

export function deviceLabel(d: Pick<Device, 'form' | 'class'>): string {
  return `Form ${d.form} ${d.class}`
}

export type ImportProblem = { row: number; fullname: string; sid: string; reason: string }
export type ReadyRow = { row: number; fullname: string; sid: string; device_id: string; form: string }

/**
 * Check every row on its own and against the rest of the file: required
 * fields, lengths, a class that exists, and a School ID used only once in
 * the file. Doesn't look at the database; the caller checks for School IDs
 * that are already taken.
 */
export function checkRows(rows: ImportRow[], devices: Device[]): { ready: ReadyRow[]; problems: ImportProblem[] } {
  const byKey = new Map(devices.map((d) => [deviceKey(d.form, d.class), d]))

  // Rows per School ID, case-insensitively: "l186" and "L186" are almost
  // certainly the same student typed twice.
  const rowsBySid = new Map<string, number[]>()
  for (const r of rows) {
    const sid = tidy(r.sid).toUpperCase()
    if (!sid) continue
    rowsBySid.set(sid, [...(rowsBySid.get(sid) ?? []), r.row])
  }

  const ready: ReadyRow[] = []
  const problems: ImportProblem[] = []

  for (const r of rows) {
    const fullname = tidy(r.fullname)
    const sid = tidy(r.sid)
    const reasons: string[] = []

    if (!fullname) reasons.push('Full name is empty')
    else if (fullname.length > FULLNAME_MAX_LENGTH) reasons.push(`Full name is over ${FULLNAME_MAX_LENGTH} characters`)

    if (!sid) reasons.push('School ID is empty')
    else if (sid.length > SID_MAX_LENGTH) reasons.push(`School ID is over ${SID_MAX_LENGTH} characters`)
    else {
      const others = (rowsBySid.get(sid.toUpperCase()) ?? []).filter((n) => n !== r.row)
      if (others.length > 0) {
        reasons.push(`School ID ${sid} is also on row${others.length > 1 ? 's' : ''} ${others.join(', ')}`)
      }
    }

    let device: Device | undefined
    if (!tidy(r.form)) reasons.push('Form is empty')
    if (!tidy(r.class)) reasons.push('Class is empty')
    if (tidy(r.form) && tidy(r.class)) {
      device = byKey.get(deviceKey(r.form, r.class))
      if (!device) {
        reasons.push(`No class "Form ${normalizeForm(r.form)} ${tidy(r.class)}" on the Devices page`)
      }
    }

    if (reasons.length > 0 || !device) {
      problems.push({ row: r.row, fullname, sid, reason: reasons.join('; ') })
    } else {
      ready.push({ row: r.row, fullname, sid, device_id: device.id, form: device.form })
    }
  }

  return { ready, problems }
}

/** The template's contents: the header row only, with a BOM so Excel reads it as UTF-8. */
export function templateCsv(): string {
  return '﻿' + IMPORT_COLUMNS.map((c) => c.name).join(',') + '\r\n'
}
