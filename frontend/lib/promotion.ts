import type { Device, Student } from './types'

// The year-end promotion rules, shared by the Promotion page's preview and the
// action that applies them, so both always agree. Plain functions, no imports
// at run time: backend/scripts/test-promotion.mjs runs them too.

export type PromotableStudent = Pick<Student, 'id' | 'sid' | 'fullname' | 'form' | 'device_id' | 'fin1' | 'fin2'>

export type PromotionStep = {
  student: PromotableStudent
  fromClass: string
  /** null = already in the last form: will be deactivated. */
  toForm: string | null
  /** The same class in the next form; null = deactivating, or no such device (skipped). */
  targetDeviceId: string | null
}

/** Forms in natural order: Form 1, Form 2, ... Form 10. */
export function sortForms(devices: Device[]): string[] {
  return [...new Set(devices.map((d) => d.form))].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true })
  )
}

/** What happens to each active student. Leaves out anyone whose device or form is unknown. */
export function planPromotion(students: PromotableStudent[], devices: Device[]): PromotionStep[] {
  const forms = sortForms(devices)
  const deviceById = new Map(devices.map((d) => [d.id, d]))
  const idByFormClass = new Map(devices.map((d) => [`${d.form}|${d.class}`, d.id]))

  const steps: PromotionStep[] = []
  for (const student of students) {
    const device = deviceById.get(student.device_id)
    const idx = forms.indexOf(student.form)
    if (!device || idx === -1) continue

    const toForm = idx === forms.length - 1 ? null : forms[idx + 1]
    const targetDeviceId = toForm ? idByFormClass.get(`${toForm}|${device.class}`) ?? null : null
    steps.push({ student, fromClass: device.class, toForm, targetDeviceId })
  }
  return steps
}

/**
 * The students' new rows, for ONE upsert on id, so the database changes all of
 * them or none. Moving them one by one could stop halfway, and applying it
 * again would then move the first ones up twice. sid and fullname are there
 * only because an upsert needs every required column. Finger slots go to 0 for
 * promoted students: they move to a different sensor.
 */
export function promotionRows(steps: PromotionStep[]) {
  const rows: (PromotableStudent & Pick<Student, 'status'>)[] = []
  for (const { student, toForm, targetDeviceId } of steps) {
    const { id, sid, fullname, form, device_id, fin1, fin2 } = student
    if (toForm === null) {
      rows.push({ id, sid, fullname, form, device_id, fin1, fin2, status: 'inactive' })
    } else if (targetDeviceId) {
      rows.push({ id, sid, fullname, form: toForm, device_id: targetDeviceId, fin1: 0, fin2: 0, status: 'active' })
    }
  }
  return rows
}
