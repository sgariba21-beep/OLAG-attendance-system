import { createAdminClient } from '@/lib/supabase/server'
import { requireRole } from '@/lib/supabase/dal'
import { fetchAllRows } from '@/lib/supabase/fetch-all'
import { planPromotion, sortForms, type PromotableStudent } from '@/lib/promotion'
import { RealtimeRefresh } from '@/components/realtime-refresh'
import { PromotionView } from './_components/promotion-view'

export type PromotionStudent = {
  id: string
  sid: string
  fullname: string
  fromForm: string
  fromClass: string
  toForm: string | null   // null = will be deactivated
  targetDeviceId: string | null  // null = no matching device (unmatched)
}

export type PromotionGroup = {
  fromForm: string
  toForm: string | null
  matched: PromotionStudent[]
  unmatched: PromotionStudent[]
}

export default async function PromotionPage() {
  await requireRole('super_admin', 'admin')
  const supabase = createAdminClient()

  const [students, devicesRes] = await Promise.all([
    fetchAllRows<PromotableStudent>((from, to) =>
      supabase
        .from('students')
        .select('id, sid, fullname, form, device_id, fin1, fin2', { count: 'exact' })
        .eq('status', 'active')
        .order('fullname')
        .order('id')
        .range(from, to)
    ),
    supabase
      .from('devices')
      .select('id, form, class')
      .order('form')
      .order('class'),
  ])

  // Never preview part of the school as if it were all of it.
  if (!students || devicesRes.error) {
    return <PromotionView groups={[]} totalActive={0} loadFailed />
  }

  // Group students by current form
  const groupMap = new Map<string, PromotionGroup>()

  for (const { student: s, fromClass, toForm, targetDeviceId } of planPromotion(students, devicesRes.data)) {
    const ps: PromotionStudent = {
      id: s.id,
      sid: s.sid,
      fullname: s.fullname,
      fromForm: s.form,
      fromClass,
      toForm,
      targetDeviceId,
    }

    if (!groupMap.has(s.form)) {
      groupMap.set(s.form, { fromForm: s.form, toForm, matched: [], unmatched: [] })
    }

    const group = groupMap.get(s.form)!
    // Deactivations (toForm === null) always go in matched — no device needed
    if (toForm === null || targetDeviceId !== null) {
      group.matched.push(ps)
    } else {
      group.unmatched.push(ps)
    }
  }

  // Return groups in sorted form order
  const groups: PromotionGroup[] = sortForms(devicesRes.data)
    .map((f) => groupMap.get(f))
    .filter((g): g is PromotionGroup => g !== undefined)

  return (
    <>
      <RealtimeRefresh />
      <PromotionView groups={groups} totalActive={students.length} />
    </>
  )
}
