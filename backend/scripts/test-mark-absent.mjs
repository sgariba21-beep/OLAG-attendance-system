// mark-absent must reach every active student, not just the first 1000 (the
// API's max_rows). Creates 1105 students, marks 3 present (one of them last in
// id order), runs mark-absent and counts: 1102 absent, the 3 still present.
//
// LOCAL STACK ONLY, on a database with no other students (mark-absent acts on
// all of them); it refuses to run otherwise. Cleans up after itself.
// Run from backend/ like test-device-auth.sh:  node scripts/test-mark-absent.mjs
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const backend = join(dirname(fileURLToPath(import.meta.url)), '..')
const env = Object.fromEntries(
  execSync('supabase status -o env', { cwd: backend, stdio: ['ignore', 'pipe', 'ignore'] })
    .toString().split(/\r?\n/).map((l) => l.match(/^(\w+)="?([^"]*)"?$/)).filter(Boolean).map((m) => [m[1], m[2]]),
)
const API = env.API_URL ?? ''
const KEY = env.SERVICE_ROLE_KEY || env.SECRET_KEY
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(API)) { console.error('Refusing to run: API_URL is not local.'); process.exit(1) }
const CRON = readFileSync(join(backend, 'supabase/functions/.env'), 'utf8').match(/^CRON_SECRET="?([^"\r\n]*)/m)?.[1]

const today = new Date().toISOString().slice(0, 10)
if ([0, 6].includes(new Date().getUTCDay())) { console.log('SKIP: mark-absent does nothing at weekends.'); process.exit(0) }

async function rest(method, path, body, headers = {}) {
  const r = await fetch(`${API}/rest/v1/${path}`, {
    method,
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
  })
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`)
  return r
}
const rows = async (path) => (await rest('GET', path)).json()
const count = async (path) =>
  Number((await rest('GET', `${path}&limit=1`, undefined, { Prefer: 'count=exact' })).headers.get('content-range').split('/')[1])
const insert = async (table, body) => (await rest('POST', table, body, { Prefer: 'return=representation' })).json()

const N = 1105
let fails = 0
const check = (name, got, want) => {
  const ok = got === want
  if (!ok) fails++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} (got ${got}, want ${want})`)
  if (!ok && process.env.GITHUB_ACTIONS) console.log(`::error::FAIL ${name} (got ${got}, want ${want})`)
}

if ((await count('students?select=id&sid=not.like.ZZABS-*')) > 0) {
  console.error('Refusing to run: this database has other students.'); process.exit(1)
}
async function cleanup() {
  for (const d of await rows('devices?select=id&form=eq.ZZABS')) {
    await rest('DELETE', `attendance?device_id=eq.${d.id}`)
    await rest('DELETE', `students?device_id=eq.${d.id}`)
  }
  await rest('DELETE', 'devices?form=eq.ZZABS')
  await rest('DELETE', 'academic?year=eq.ZZABS')
}

await cleanup()
try {
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
  let [term] = await rows('academic?select=id&status=eq.active')
  if (!term) [term] = await insert('academic', { term: 'Term 1', year: 'ZZABS', status: 'active', start_date: day(-10), end_date: day(10) })
  const [device] = await insert('devices', { form: 'ZZABS', class: 'Paging' })
  await rest('POST', 'students', Array.from({ length: N }, (_, i) => ({
    sid: `ZZABS-${i}`, fullname: `Paging ${i}`, form: 'ZZABS', fin1: 0, fin2: 0, device_id: device.id,
  })))
  const first = await rows('students?select=id&order=id.asc&limit=2')
  const last = await rows('students?select=id&order=id.desc&limit=1')
  await rest('POST', 'attendance', [...first, ...last].map((s, i) => ({
    sid: s.id, academic_id: term.id, device_id: device.id, date: today, time: '07:30:00', status: 'present', scan_id: `zzabs-${i}`,
  })))

  const run = () => fetch(`${API}/functions/v1/mark-absent`, { method: 'POST', headers: { 'x-cron-secret': CRON, 'Content-Type': 'application/json' }, body: '{}' })
  const r = await run()
  console.log(`mark-absent -> ${r.status} ${await r.text()}`)
  check('HTTP status', r.status, 200)
  const q = `attendance?select=id&date=eq.${today}&device_id=eq.${device.id}`
  check('absent rows', await count(`${q}&status=eq.absent`), N - 3)
  check('present rows untouched', await count(`${q}&status=eq.present`), 3)
  check('second run', (await run()).status, 200)
  check('second run adds nothing', await count(q), N)
} finally {
  await cleanup()
}
console.log(fails ? `${fails} check(s) failed.` : 'All checks passed.')
if (process.env.GITHUB_ACTIONS) console.log(`::notice::test-mark-absent: ${fails} failed`)
process.exit(fails ? 1 : 0)
