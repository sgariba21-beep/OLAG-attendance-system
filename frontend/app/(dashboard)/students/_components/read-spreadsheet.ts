/**
 * Reads an uploaded .csv or .xlsx into rows of text cells, in the browser.
 *
 * Row i of the result is spreadsheet row i + 1 (blank rows stay as empty
 * arrays), so row numbers shown to the user match what Excel shows them.
 * Excel files: the first sheet only, values as stored (no formatting).
 */

import { strFromU8, unzipSync } from 'fflate'

export class SpreadsheetError extends Error {}

export async function readSpreadsheet(file: File): Promise<string[][]> {
  const name = file.name.toLowerCase()
  const bytes = new Uint8Array(await file.arrayBuffer())

  if (name.endsWith('.csv') || name.endsWith('.txt')) return parseCsv(decodeText(bytes))
  if (name.endsWith('.xlsx')) return readXlsx(bytes)
  if (name.endsWith('.xls')) {
    throw new SpreadsheetError(
      'Old-style .xls files can\'t be read. In Excel, use File → Save As and choose "Excel Workbook (.xlsx)" or "CSV UTF-8".',
    )
  }
  throw new SpreadsheetError('Only .xlsx (Excel) and .csv files can be imported.')
}

// ─── CSV ──────────────────────────────────────────────────────────────────────

/** UTF-8 if the bytes are valid UTF-8 (Excel's "CSV UTF-8"), else Windows-1252 (Excel's plain "CSV"). */
function decodeText(bytes: Uint8Array): string {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes)
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/** Comma, semicolon (Excel in some regions) or tab: whichever the first line uses most. */
function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? ''
  const counts = [',', ';', '\t'].map((d) => ({ d, n: firstLine.split(d).length - 1 }))
  counts.sort((a, b) => b.n - a.n)
  return counts[0].n > 0 ? counts[0].d : ','
}

/** RFC 4180: quoted fields may hold the delimiter, newlines and doubled quotes. */
export function parseCsv(text: string): string[][] {
  const delimiter = detectDelimiter(text)
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++ } else inQuotes = false
      } else field += ch
      continue
    }
    if (ch === '"' && field === '') inQuotes = true
    else if (ch === delimiter) { row.push(field); field = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field); field = ''
      rows.push(isBlank(row) ? [] : row); row = []
    } else field += ch
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(isBlank(row) ? [] : row)
  }
  return rows
}

function isBlank(row: string[]): boolean {
  return row.every((c) => c.trim() === '')
}

// ─── XLSX ─────────────────────────────────────────────────────────────────────

function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new SpreadsheetError('This Excel file looks damaged. Open it in Excel, save it again, and retry.')
  }
  return doc
}

/** Elements by local name, whatever namespace prefix the writer used. */
function els(root: Document | Element, localName: string): Element[] {
  return Array.from(root.getElementsByTagNameNS('*', localName))
}

function unzip(bytes: Uint8Array, wanted: (name: string) => boolean): Record<string, Uint8Array> {
  try {
    return unzipSync(bytes, { filter: (f) => wanted(f.name) })
  } catch {
    throw new SpreadsheetError(
      "This file can't be opened as an Excel workbook. If it's password-protected, remove the password; otherwise save it again as .xlsx or CSV.",
    )
  }
}

/** The path of the workbook's first sheet, e.g. "xl/worksheets/sheet1.xml". */
function firstSheetPath(bytes: Uint8Array): string {
  const files = unzip(bytes, (n) => n === 'xl/workbook.xml' || n === 'xl/_rels/workbook.xml.rels')
  const fallback = 'xl/worksheets/sheet1.xml'
  if (!files['xl/workbook.xml'] || !files['xl/_rels/workbook.xml.rels']) return fallback

  const sheet = els(parseXml(strFromU8(files['xl/workbook.xml'])), 'sheet')[0]
  // The relationship id is r:id (prefix varies; plain "sheetId" has no namespace).
  const relId = sheet && Array.from(sheet.attributes).find((a) => a.localName === 'id' && a.namespaceURI)?.value
  if (!relId) return fallback

  const rel = els(parseXml(strFromU8(files['xl/_rels/workbook.xml.rels'])), 'Relationship')
    .find((r) => r.getAttribute('Id') === relId)
  const target = rel?.getAttribute('Target')
  if (!target) return fallback
  return target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`
}

/** "B12" → column 1 (zero-based). */
function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? ''
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

/** A shared or inline string: every text run, minus phonetic guides. */
function richText(el: Element): string {
  return els(el, 't')
    .filter((t) => (t.parentNode as Element | null)?.localName !== 'rPh')
    .map((t) => t.textContent ?? '')
    .join('')
}

function readXlsx(bytes: Uint8Array): string[][] {
  // Every .xlsx is a zip, which starts "PK".
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new SpreadsheetError(
      "This file isn't a valid .xlsx workbook. If it's password-protected, remove the password; otherwise save it again as .xlsx or CSV.",
    )
  }

  const sheetPath = firstSheetPath(bytes)
  const files = unzip(bytes, (n) => n === sheetPath || n === 'xl/sharedStrings.xml')
  if (!files[sheetPath]) throw new SpreadsheetError('No sheet found in this Excel file.')

  const shared = files['xl/sharedStrings.xml']
    ? els(parseXml(strFromU8(files['xl/sharedStrings.xml'])), 'si').map(richText)
    : []

  const rows: string[][] = []
  let nextRow = 0
  for (const rowEl of els(parseXml(strFromU8(files[sheetPath])), 'row')) {
    const r = Number(rowEl.getAttribute('r'))
    const rowIdx = Number.isInteger(r) && r > 0 ? r - 1 : nextRow
    nextRow = rowIdx + 1

    const cells: string[] = []
    let nextCol = 0
    for (const c of Array.from(rowEl.children).filter((el) => el.localName === 'c')) {
      const ref = c.getAttribute('r')
      const colIdx = ref ? columnIndex(ref) : nextCol
      nextCol = colIdx + 1

      const type = c.getAttribute('t')
      const v = els(c, 'v')[0]?.textContent ?? ''
      let value: string
      if (type === 's') value = shared[Number(v)] ?? ''
      else if (type === 'inlineStr') value = els(c, 'is')[0] ? richText(els(c, 'is')[0]) : ''
      else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE'
      else value = v // numbers, formula results ("str"), errors ("e")

      while (cells.length < colIdx) cells.push('')
      cells[colIdx] = value
    }

    while (rows.length < rowIdx) rows.push([])
    rows[rowIdx] = isBlank(cells) ? [] : cells
  }
  return rows
}
