/**
 * RBAC coverage check.
 *
 * Asserts that every page.tsx under app/(dashboard) calls requireRole(...) directly.
 * OLAG's dashboard tree is flat (no nested route group carries an implicit gate), so
 * every page must call requireRole itself — even pages open to all roles call it
 * with all three roles listed (see app/(dashboard)/attendance/page.tsx).
 *
 * Run: node scripts/check-rbac.mjs
 * Add to CI: package.json "check:rbac": "node scripts/check-rbac.mjs"
 *
 * A new page that forgets a role gate will fail this check and block the merge.
 */

import { readFileSync, readdirSync, statSync } from 'fs'
import { join, relative } from 'path'
import { fileURLToPath } from 'url'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const DASHBOARD_DIR = join(__dirname, '..', 'app', '(dashboard)')

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, files)
    else if (entry === 'page.tsx' || entry === 'page.ts') files.push(full)
  }
  return files
}

const pages  = walk(DASHBOARD_DIR)
const errors = []

for (const page of pages) {
  const rel = relative(DASHBOARD_DIR, page)
  const src = readFileSync(page, 'utf8')
  if (!src.includes('requireRole(')) {
    errors.push(`  UNGATED: app/(dashboard)/${rel}`)
  }
}

if (errors.length > 0) {
  console.error('\n[check-rbac] The following pages lack a role gate:\n')
  errors.forEach(e => console.error(e))
  console.error(`
Call requireRole(...) directly inside the page's default export
(list all roles that may access it if the page is open to everyone).
`)
  process.exit(1)
}

console.log(`[check-rbac] All ${pages.length} dashboard pages have a role gate. ✓`)
