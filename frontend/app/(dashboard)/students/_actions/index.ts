'use server'

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/server'
import { requireRole } from '@/lib/supabase/dal'
import {
  IMPORT_COLUMNS, IMPORT_MAX_ROWS, checkRows,
  type ImportProblem, type ImportRow, type ReadyRow,
} from '@/lib/student-import'
import type { Device } from '@/lib/types'

export type StudentFormData = {
  sid: string
  fullname: string
  device_id: string
  fin1: number
  fin2: number
}

export async function createStudent(data: StudentFormData) {
  await requireRole('super_admin', 'admin')
  const supabase = createAdminClient()

  const device = await supabase
    .from('devices')
    .select('form')
    .eq('id', data.device_id)
    .single()

  if (!device.data) return { error: 'Device not found.', id: null }

  const { data: newStudent, error } = await supabase
    .from('students')
    .insert({
      sid: data.sid.trim(),
      fullname: data.fullname.trim(),
      device_id: data.device_id,
      form: device.data.form,
      fin1: 0,
      fin2: 0,
      status: 'active',
    })
    .select('id')
    .single()

  if (error) {
    if (error.code === '23505') return { error: 'A student with that school ID already exists.', id: null }
    return { error: error.message, id: null }
  }

  revalidatePath('/students')
  return { error: null, id: newStudent.id as string }
}

export async function updateStudent(id: string, data: StudentFormData) {
  await requireRole('super_admin', 'admin')
  const supabase = createAdminClient()

  const device = await supabase
    .from('devices')
    .select('form')
    .eq('id', data.device_id)
    .single()

  if (!device.data) return { error: 'Device not found.' }

  const { error } = await supabase
    .from('students')
    .update({
      sid: data.sid.trim(),
      fullname: data.fullname.trim(),
      device_id: data.device_id,
      form: device.data.form,
      // fin1/fin2 are managed exclusively by the enrollment workflow — never touched here
    })
    .eq('id', id)

  if (error) {
    if (error.code === '23505') return { error: 'A student with that school ID already exists.' }
    return { error: error.message }
  }

  revalidatePath('/students')
  return { error: null }
}

export async function setStudentStatus(id: string, status: 'active' | 'inactive') {
  await requireRole('super_admin', 'admin')
  const supabase = createAdminClient()

  const { error } = await supabase
    .from('students')
    .update({ status })
    .eq('id', id)

  if (error) return { error: error.message }

  revalidatePath('/students')
  return { error: null }
}

// ─── Bulk import ─────────────────────────────────────────────────────────────

export type ImportExisting = { row: number; fullname: string; sid: string; existingSid: string }

export type ImportCheck = {
  error: string | null
  ready: ReadyRow[]
  existing: ImportExisting[]
  problems: ImportProblem[]
}

/** Reject anything that isn't the shape the dialog sends. */
function parseImportRows(input: unknown): ImportRow[] | null {
  if (!Array.isArray(input) || input.length > IMPORT_MAX_ROWS) return null
  const rows: ImportRow[] = []
  for (const item of input) {
    if (typeof item !== 'object' || item === null) return null
    const rec = item as Record<string, unknown>
    if (!Number.isInteger(rec.row)) return null
    const row = { row: rec.row as number } as ImportRow
    for (const { key } of IMPORT_COLUMNS) {
      if (typeof rec[key] !== 'string') return null
      row[key] = rec[key] as string
    }
    rows.push(row)
  }
  return rows
}

/** Every School ID in the database, upper-cased → as stored. Paged: the API returns at most 1000 rows per request. */
async function existingSids(supabase: ReturnType<typeof createAdminClient>): Promise<Map<string, string> | null> {
  const PAGE = 1000
  const sids = new Map<string, string>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('students')
      .select('sid')
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) return null
    for (const s of data) sids.set((s.sid as string).toUpperCase(), s.sid as string)
    if (data.length < PAGE) return sids
  }
}

/** The full server-side check: row rules, classes that exist, School IDs not already taken. */
async function analyzeImport(input: unknown): Promise<ImportCheck> {
  const empty = { ready: [], existing: [], problems: [] }
  const rows = parseImportRows(input)
  if (!rows) return { error: `The file couldn't be read as student rows (at most ${IMPORT_MAX_ROWS}).`, ...empty }

  const supabase = createAdminClient()
  const [devicesRes, sids] = await Promise.all([
    supabase.from('devices').select('id, form, class'),
    existingSids(supabase),
  ])
  if (devicesRes.error || !sids) return { error: 'Could not load classes and students. Try again.', ...empty }

  const { ready, problems } = checkRows(rows, devicesRes.data as Device[])
  const existing: ImportExisting[] = []
  const fresh: ReadyRow[] = []
  for (const r of ready) {
    const taken = sids.get(r.sid.toUpperCase())
    if (taken) existing.push({ row: r.row, fullname: r.fullname, sid: r.sid, existingSid: taken })
    else fresh.push(r)
  }
  return { error: null, ready: fresh, existing, problems }
}

/** Check an import without writing anything: what would be added, skipped as existing, or rejected. */
export async function checkStudentImport(rows: unknown): Promise<ImportCheck> {
  await requireRole('super_admin', 'admin')
  return analyzeImport(rows)
}

export type ImportResult = {
  error: string | null
  created: number
  /** Rows the final check skipped: already in the system, or a problem found since the preview. */
  skipped: number
}

/**
 * Add every row that passes the checks, in one insert (all or nothing).
 * Rows that fail, or whose School ID is already taken, are skipped, so the
 * same file can be uploaded again after fixing its problem rows.
 */
export async function importStudents(rows: unknown): Promise<ImportResult> {
  await requireRole('super_admin', 'admin')
  const check = await analyzeImport(rows)
  if (check.error) return { error: check.error, created: 0, skipped: 0 }

  const skippedBefore = check.existing.length + check.problems.length
  if (check.ready.length === 0) return { error: null, created: 0, skipped: skippedBefore }

  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('students')
    .upsert(
      check.ready.map((r) => ({
        sid: r.sid,
        fullname: r.fullname,
        device_id: r.device_id,
        form: r.form,
        fin1: 0,
        fin2: 0,
        status: 'active',
      })),
      // A School ID added by someone else since the check is skipped, not an error.
      { onConflict: 'sid', ignoreDuplicates: true },
    )
    .select('id')

  if (error) return { error: `Nothing was imported: ${error.message}`, created: 0, skipped: 0 }

  const created = data?.length ?? 0
  revalidatePath('/students')
  return { error: null, created, skipped: skippedBefore + (check.ready.length - created) }
}
