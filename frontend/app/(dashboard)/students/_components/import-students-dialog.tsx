'use client'

import { useRef, useState } from 'react'
import { Download, Loader2, Upload } from 'lucide-react'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import {
  IMPORT_COLUMNS, IMPORT_MAX_FILE_BYTES, IMPORT_MAX_ROWS,
  deviceLabel, matchHeaders, templateCsv, type ImportRow,
} from '@/lib/student-import'
import type { Device } from '@/lib/types'
import { checkStudentImport, importStudents, type ImportCheck, type ImportResult } from '../_actions'
import { SpreadsheetError, readSpreadsheet } from './read-spreadsheet'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  devices: Device[]
  /** Only super admins enroll fingerprints; the closing note says who does it. */
  canEnroll: boolean
}

type Stage =
  | { kind: 'intro' }
  | { kind: 'reading'; fileName: string }
  | { kind: 'file-error'; fileName: string; message: string; found?: string[] }
  | { kind: 'preview'; fileName: string; rows: ImportRow[]; check: ImportCheck; ignored: string[] }
  | { kind: 'done'; result: ImportResult }

/** Longest cell sent to the server: longer than any valid value, so over-long cells are still reported as such. */
const CELL_CAP = 300
/** Rows listed per section in the preview; the rest are counted. */
const LIST_LIMIT = 100

const ACCEPT = '.xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv'

function plural(n: number, word: string) {
  return `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`
}

function downloadTemplate() {
  const url = URL.createObjectURL(new Blob([templateCsv()], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'student-import-template.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Reads the file and checks it: the header row here, every data row on the server. */
async function inspectFile(file: File): Promise<Stage> {
  const fileName = file.name
  if (file.size > IMPORT_MAX_FILE_BYTES) {
    return { kind: 'file-error', fileName, message: `This file is over ${IMPORT_MAX_FILE_BYTES / 1024 / 1024} MB. Split it into smaller files.` }
  }

  let cells: string[][]
  try {
    cells = await readSpreadsheet(file)
  } catch (e) {
    const message = e instanceof SpreadsheetError ? e.message : "This file couldn't be read. Save it again as .xlsx or CSV and retry."
    return { kind: 'file-error', fileName, message }
  }

  const headerIdx = cells.findIndex((r) => r.length > 0)
  if (headerIdx === -1) return { kind: 'file-error', fileName, message: 'This file is empty.' }

  const header = matchHeaders(cells[headerIdx])
  if (!header.ok) {
    const parts: string[] = []
    if (header.missing.length) parts.push(`Missing column${header.missing.length > 1 ? 's' : ''}: ${header.missing.join(', ')}.`)
    if (header.duplicated.length) parts.push(`More than one column named: ${header.duplicated.join(', ')}.`)
    return { kind: 'file-error', fileName, message: parts.join(' '), found: header.found }
  }

  const rows: ImportRow[] = []
  for (let i = headerIdx + 1; i < cells.length; i++) {
    if (cells[i].length === 0) continue
    const row = { row: i + 1 } as ImportRow
    for (const { key } of IMPORT_COLUMNS) {
      row[key] = (cells[i][header.indexes[key]] ?? '').slice(0, CELL_CAP)
    }
    rows.push(row)
  }

  if (rows.length === 0) {
    return { kind: 'file-error', fileName, message: 'The column names are right, but there are no students under them.' }
  }
  if (rows.length > IMPORT_MAX_ROWS) {
    return {
      kind: 'file-error',
      fileName,
      message: `This file has ${rows.length.toLocaleString()} students; at most ${IMPORT_MAX_ROWS.toLocaleString()} can be imported at a time. Split it into smaller files.`,
    }
  }

  try {
    const check = await checkStudentImport(rows)
    if (check.error) return { kind: 'file-error', fileName, message: check.error }
    return { kind: 'preview', fileName, rows, check, ignored: header.ignored }
  } catch {
    return { kind: 'file-error', fileName, message: "The rows couldn't be checked. Check your connection and try again." }
  }
}

// ─── pieces ──────────────────────────────────────────────────────────────────

function ColumnTable() {
  return (
    <div className="rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Column name</TableHead>
            <TableHead>What goes in it</TableHead>
            <TableHead>Example</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {IMPORT_COLUMNS.map((c) => (
            <TableRow key={c.key}>
              <TableCell className="font-medium whitespace-nowrap">{c.name}</TableCell>
              <TableCell className="text-muted-foreground">{c.description}</TableCell>
              <TableCell className="font-mono text-xs whitespace-nowrap">{c.example}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function MoreNote({ total }: { total: number }) {
  if (total <= LIST_LIMIT) return null
  return <p className="px-3 py-2 text-xs text-muted-foreground">…and {(total - LIST_LIMIT).toLocaleString()} more.</p>
}

// ─── main dialog ─────────────────────────────────────────────────────────────

/** Mount with a fresh `key` each time it opens: every open starts at the column notice. */
export function ImportStudentsDialog({ open, onOpenChange, devices, canEnroll }: Props) {
  const [stage, setStage] = useState<Stage>({ kind: 'intro' })
  const [acknowledged, setAcknowledged] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const deviceById = new Map(devices.map((d) => [d.id, d]))
  const noClasses = devices.length === 0

  function chooseFile() {
    fileInput.current?.click()
  }

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // so picking the same file again (after fixing it) still fires
    if (!file) return
    setImportError(null)
    setStage({ kind: 'reading', fileName: file.name })
    setStage(await inspectFile(file))
  }

  async function handleImport(rows: ImportRow[]) {
    setImporting(true)
    setImportError(null)
    try {
      const result = await importStudents(rows)
      if (result.error) setImportError(result.error)
      else setStage({ kind: 'done', result })
    } catch {
      setImportError('The import could not be completed. Check your connection, then check the student list before trying again.')
    } finally {
      setImporting(false)
    }
  }

  const hiddenInput = (
    <input ref={fileInput} type="file" accept={ACCEPT} className="hidden" onChange={handleFile} />
  )

  let body: React.ReactNode
  let footer: React.ReactNode

  switch (stage.kind) {
    case 'intro':
      body = (
        <>
          <Alert variant="warning">
            <AlertTitle>Check your column names before you upload</AlertTitle>
            <AlertDescription>
              The first row of the file must have these four column names. Capital letters and
              spacing don&apos;t matter; any other columns are ignored. A file without them
              won&apos;t be accepted.
            </AlertDescription>
          </Alert>

          <ColumnTable />

          <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
            <li>One student per row, under the column names. Excel files: the first sheet is read.</li>
            <li>Excel (.xlsx) or CSV, at most {IMPORT_MAX_ROWS.toLocaleString()} students per file.</li>
            <li>Form and Class must match a class on the Devices page.</li>
            <li>School IDs that start with 0: format that column as Text in Excel before typing them, or Excel drops the 0.</li>
            <li>Students whose School ID is already in the system are skipped, never changed.</li>
          </ul>

          <div className="space-y-1.5">
            <p className="text-xs font-medium">Classes on the Devices page</p>
            {noClasses ? (
              <Alert variant="error">
                <AlertDescription>
                  There are no classes yet. Add a device for each class on the Devices page first.
                </AlertDescription>
              </Alert>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {devices.map((d) => (
                  <span key={d.id} className="rounded-md border bg-muted/40 px-2 py-0.5 text-xs">
                    <span className="text-muted-foreground">Form</span> {d.form}
                    <span className="text-muted-foreground"> · Class</span> {d.class}
                  </span>
                ))}
              </div>
            )}
          </div>

          <Button type="button" variant="outline" size="sm" onClick={downloadTemplate} className="w-fit">
            <Download /> Download a template (.csv)
          </Button>

          <label className="flex items-start gap-2.5 rounded-lg border p-3 text-sm">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-primary"
            />
            <span>
              The first row of my file has the column names{' '}
              {IMPORT_COLUMNS.map((c, i) => (
                <span key={c.key}>
                  <span className="font-medium">{c.name}</span>
                  {i < IMPORT_COLUMNS.length - 2 ? ', ' : i === IMPORT_COLUMNS.length - 2 ? ' and ' : ''}
                </span>
              ))}.
            </span>
          </label>
        </>
      )
      footer = (
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="button" onClick={chooseFile} disabled={!acknowledged || noClasses}>
            <Upload /> Choose file
          </Button>
        </>
      )
      break

    case 'reading':
      body = (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Reading and checking <span className="font-medium text-foreground">{stage.fileName}</span>…
        </div>
      )
      footer = null
      break

    case 'file-error':
      body = (
        <>
          <Alert variant="error">
            <AlertTitle>{stage.fileName} can&apos;t be imported</AlertTitle>
            <AlertDescription>{stage.message}</AlertDescription>
          </Alert>
          {stage.found && (
            <>
              <p className="text-sm">
                Columns found in the first row:{' '}
                {stage.found.length
                  ? stage.found.map((f, i) => (
                      <span key={i}>
                        <span className="rounded bg-muted px-1 font-mono text-xs">{f}</span>
                        {i < stage.found!.length - 1 ? ' ' : ''}
                      </span>
                    ))
                  : <span className="text-muted-foreground">none</span>}
              </p>
              <p className="text-sm text-muted-foreground">
                Rename the columns in your file to match these, save it, and choose it again:
              </p>
              <ColumnTable />
            </>
          )}
        </>
      )
      footer = (
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          <Button type="button" onClick={chooseFile}><Upload /> Choose another file</Button>
        </>
      )
      break

    case 'preview': {
      const { ready, existing, problems } = stage.check
      const skipped = existing.length + problems.length
      body = (
        <>
          <p className="text-sm text-muted-foreground">
            Checked <span className="font-medium text-foreground">{stage.fileName}</span>:{' '}
            {plural(stage.rows.length, 'row')}. Nothing has been added yet.
          </p>

          <Alert variant={ready.length > 0 ? 'success' : 'warning'}>
            <AlertTitle>
              {ready.length > 0 ? `${plural(ready.length, 'student')} ready to import` : 'No new students to import'}
            </AlertTitle>
            {stage.ignored.length > 0 && (
              <AlertDescription>Ignored columns: {stage.ignored.join(', ')}.</AlertDescription>
            )}
          </Alert>

          {ready.length > 0 && (
            <details className="rounded-lg border">
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Students to be added</summary>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Row</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead>School ID</TableHead>
                    <TableHead>Class</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ready.slice(0, LIST_LIMIT).map((r) => {
                    const d = deviceById.get(r.device_id)
                    return (
                      <TableRow key={r.row}>
                        <TableCell className="tabular-nums text-muted-foreground">{r.row}</TableCell>
                        <TableCell>{r.fullname}</TableCell>
                        <TableCell className="font-mono text-xs">{r.sid}</TableCell>
                        <TableCell className="whitespace-nowrap">{d ? deviceLabel(d) : '—'}</TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
              <MoreNote total={ready.length} />
            </details>
          )}

          {problems.length > 0 && (
            <details open className="rounded-lg border border-destructive/30">
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-destructive">
                {plural(problems.length, 'row')} with problems: will be skipped
              </summary>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Row</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead>School ID</TableHead>
                    <TableHead>Problem</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {problems.slice(0, LIST_LIMIT).map((p) => (
                    <TableRow key={p.row}>
                      <TableCell className="tabular-nums text-muted-foreground">{p.row}</TableCell>
                      <TableCell>{p.fullname || '—'}</TableCell>
                      <TableCell className="font-mono text-xs">{p.sid || '—'}</TableCell>
                      <TableCell className="whitespace-normal text-destructive">{p.reason}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <MoreNote total={problems.length} />
            </details>
          )}

          {existing.length > 0 && (
            <details className="rounded-lg border">
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
                {plural(existing.length, 'student')} already in the system: will be skipped
              </summary>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Row</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead>School ID</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {existing.slice(0, LIST_LIMIT).map((x) => (
                    <TableRow key={x.row}>
                      <TableCell className="tabular-nums text-muted-foreground">{x.row}</TableCell>
                      <TableCell>{x.fullname}</TableCell>
                      <TableCell className="font-mono text-xs">
                        {x.sid}
                        {x.existingSid !== x.sid && (
                          <span className="text-muted-foreground"> (saved as {x.existingSid})</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <MoreNote total={existing.length} />
            </details>
          )}

          {skipped > 0 && ready.length > 0 && (
            <p className="text-xs text-muted-foreground">
              To add the skipped rows later, fix them in your file and upload it again: students
              already added are skipped then, so nobody is added twice.
            </p>
          )}

          {importError && (
            <Alert variant="error">
              <AlertDescription>{importError}</AlertDescription>
            </Alert>
          )}
        </>
      )
      footer = (
        <>
          <Button type="button" variant="outline" onClick={chooseFile} disabled={importing}>
            Choose another file
          </Button>
          <Button type="button" onClick={() => void handleImport(stage.rows)} disabled={importing || ready.length === 0}>
            {importing ? <Loader2 className="animate-spin" /> : null}
            {importing ? 'Importing…' : `Import ${plural(ready.length, 'student')}`}
          </Button>
        </>
      )
      break
    }

    case 'done': {
      const { created, skipped } = stage.result
      body = (
        <>
          <Alert variant={created > 0 ? 'success' : 'warning'}>
            <AlertTitle>
              {created > 0 ? `Added ${plural(created, 'student')}` : 'No students were added'}
            </AlertTitle>
            {skipped > 0 && (
              <AlertDescription>
                {plural(skipped, 'row')} skipped (already in the system, or with a problem).
              </AlertDescription>
            )}
          </Alert>
          {created > 0 && (
            <p className="text-sm text-muted-foreground">
              New students can&apos;t scan in until their fingerprints are enrolled, and are marked
              absent each school day until then.{' '}
              {canEnroll
                ? 'Enroll them with Edit on each student’s row.'
                : 'A super admin enrolls them with Edit on each student’s row.'}
            </p>
          )}
        </>
      )
      footer = <Button type="button" onClick={() => onOpenChange(false)}>Done</Button>
      break
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!importing) onOpenChange(v) }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import students from a file</DialogTitle>
        </DialogHeader>
        <div className="min-w-0 space-y-4 py-2">{body}</div>
        {hiddenInput}
        {footer && <DialogFooter>{footer}</DialogFooter>}
      </DialogContent>
    </Dialog>
  )
}
