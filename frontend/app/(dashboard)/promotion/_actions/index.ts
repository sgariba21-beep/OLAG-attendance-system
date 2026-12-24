'use server'

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/server'
import { requireRole } from '@/lib/supabase/dal'
import { fetchAllRows } from '@/lib/supabase/fetch-all'
import { planPromotion, promotionRows, type PromotableStudent } from '@/lib/promotion'

/**
 * Applies promotion to every active student:
 *   - Form N → Form N+1 (same class letter, matched device)
 *   - Last form → status = inactive
 *   - No matching next-form device → skipped (shown as warning in preview)
 *
 * Finger slots are reset to 0 because the student is moving to a new physical sensor.
 * All in one write: either everyone moves or nobody does (see promotionRows).
 */
export async function applyPromotion() {
  await requireRole('super_admin', 'admin')
  const supabase = createAdminClient()
  const failed = (error: string) => ({ error, promoted: 0, deactivated: 0 })

  // Fresh data — never trust client-passed lists for destructive operations
  const [students, devicesRes] = await Promise.all([
    fetchAllRows<PromotableStudent>((from, to) =>
      supabase
        .from('students')
        .select('id, sid, fullname, form, device_id, fin1, fin2', { count: 'exact' })
        .eq('status', 'active')
        .order('id')
        .range(from, to)
    ),
    supabase.from('devices').select('id, form, class'),
  ])
  if (!students || devicesRes.error) return failed('Could not load every student. Nothing was changed. Try again.')

  const rows = promotionRows(planPromotion(students, devicesRes.data))
  if (rows.length === 0) return failed('No students can be promoted.')

  const { error } = await supabase.from('students').upsert(rows, { onConflict: 'id' })
  if (error) {
    console.error(`applyPromotion: ${error.message}`)
    return failed('Could not apply the promotion. Reload this page and check the numbers before trying again.')
  }

  revalidatePath('/students')
  revalidatePath('/promotion')

  const deactivated = rows.filter((r) => r.status === 'inactive').length
  return { error: null, promoted: rows.length - deactivated, deactivated }
}
