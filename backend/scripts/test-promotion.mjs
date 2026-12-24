// The year-end promotion against a real database, with the dashboard's own
// rules (frontend/lib/promotion.ts): 1205 students move up exactly one form in
// one write, and a write with one bad row changes nobody.
//
// LOCAL STACK ONLY; cleans up after itself. Needs Node 24 (it imports a .ts
// file). Run from backend/:  node scripts/test-promotion.mjs
import { execSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { planPromotion, promotionRows } from '../../frontend/lib/promotion.ts'

const backend = join(dirname(fileURLToPath(import.meta.url)), '..')
const env = Object.fromEntries(
  execSync('supabase status -o env', { cwd: backend, stdio: ['ignore', 'pipe', 'ignore'] })
    .toString().split(/\r?\n/).map((l) => l.match(/^(\w+)="?([^"]*)"?$/)).filter(Boolean).map((m) => [m[1], m[2]]),
)
const API = env.API_URL ?? ''
const KEY = env.SERVICE_ROLE_KEY || env.SECRET_KEY
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(API)) { console.error('Refusing to run: API_URL is not local.'); process.exit(1) }

const send = (method, path, body, prefer) => fetch(`${API}/rest/v1/${path}`, {
  method,
  headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...(prefer && { Prefer: prefer }) },
  body: body && JSON.stringify(body),
})
async function ok(...args) {
  const r = await send(...args)
  if (!r.ok) throw new Error(`${args[0]} ${args[1]}: ${r.status} ${await r.text()}`)
  return r
}
async function students() {
  const all = []
  for (;;) {
    const page = await (await ok('GET', `students?select=id,sid,fullname,form,device_id,fin1,fin2,status,created_at&sid=like.ZZPROMO-*&order=id&limit=1000&offset=${all.length}`)).json()
    if (page.length === 0) return all
    all.push(...page)
  }
}
let fails = 0
const check = (name, got, want) => {
  const pass = got === want
  if (!pass) fails++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name} (got ${got}, want ${want})`)
  if (!pass && process.env.GITHUB_ACTIONS) console.log(`::error::FAIL ${name} (got ${got}, want ${want})`)
}
const upsert = (rows) => send('POST', 'students?on_conflict=id', rows, 'resolution=merge-duplicates,return=minimal')
const FORMS = ['ZZPROMO 1', 'ZZPROMO 2', 'ZZPROMO 3']
async function cleanup() {
  await ok('DELETE', 'students?sid=like.ZZPROMO-*')
  await ok('DELETE', 'devices?form=like.ZZPROMO*')
}

await cleanup()
try {
  // Class B has no Form 3, so its Form 2 students must stay where they are.
  const devices = await (await ok('POST', 'devices',
    [...FORMS.map((form) => ({ form, class: 'A' })), ...FORMS.slice(0, 2).map((form) => ({ form, class: 'B' }))],
    'return=representation')).json()
  await ok('POST', 'students', Array.from({ length: 1205 }, (_, i) => {
    const d = devices[i % 5]
    return { sid: `ZZPROMO-${i}`, fullname: `Promo ${i}`, form: d.form, device_id: d.id, fin1: i % 60 + 1, fin2: 0, status: 'active' }
  }))
  const before = await students()
  check('students read', before.length, 1205)
  const rows = promotionRows(planPromotion(before, devices))
  check('rows to write (class B Form 2 skipped)', rows.length, 964)

  const bad = await upsert([...rows.slice(0, -1), { ...rows.at(-1), status: 'broken' }])
  check('write with one bad row is refused', bad.ok, false)
  check('...and changes nobody', JSON.stringify(await students()) === JSON.stringify(before), true)

  const good = await upsert(rows)
  check('promotion written', good.ok, true)
  if (!good.ok) console.log(await good.text())

  const after = new Map((await students()).map((s) => [s.id, s]))
  const dev = new Map(devices.map((d) => [d.id, d]))
  let wrong = 0
  for (const b of before) {
    const a = after.get(b.id), from = dev.get(b.device_id), to = dev.get(a?.device_id)
    const same = a && a.sid === b.sid && a.fullname === b.fullname && a.created_at === b.created_at
    const step = FORMS.indexOf(b.form)
    const right = step === 2
      ? a?.status === 'inactive' && a.form === b.form && a.device_id === b.device_id && a.fin1 === b.fin1
      : from.class === 'B' && step === 1
        ? JSON.stringify(a) === JSON.stringify(b)
        : a?.status === 'active' && a.form === FORMS[step + 1] && to?.form === a.form && to.class === from.class && a.fin1 === 0
    if (!same || !right) wrong++
  }
  check('students still there', after.size, 1205)
  check('students not exactly one step on', wrong, 0)
} finally {
  await cleanup()
}
console.log(fails ? `${fails} check(s) failed.` : 'All checks passed.')
if (process.env.GITHUB_ACTIONS) console.log(`::notice::test-promotion: ${fails} failed`)
process.exit(fails ? 1 : 0)
