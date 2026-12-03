import { createAdminClient } from '@/lib/supabase/server'
import { requireRole } from '@/lib/supabase/dal'
import { keyFingerprint } from '@/lib/devices'
import { setupPortalPassword } from '@/lib/devices-server'
import { DevicesView } from './_components/devices-view'
import { RealtimeRefresh } from '@/components/realtime-refresh'
import type { DeviceWithKey } from '@/lib/types'

export default async function DevicesPage() {
  await requireRole('super_admin')
  const supabase = createAdminClient()

  const { data } = await supabase
    .from('devices')
    .select('id, form, class, secret_hash, secret_set_at')
    .order('form')
    .order('class')

  // The hash stays on the server: the browser only gets its 8-character
  // fingerprint, to compare with what the device prints, and the setup
  // portal password derived from it (this page is super-admin only).
  const devices: DeviceWithKey[] = (data ?? []).map((d) => ({
    id: d.id,
    form: d.form,
    class: d.class,
    keyFingerprint: d.secret_hash ? keyFingerprint(d.secret_hash) : null,
    keySetAt: d.secret_set_at ?? null,
    setupPassword: d.secret_hash ? setupPortalPassword(d.secret_hash) : null,
  }))

  return (
    <>
      <RealtimeRefresh />
      <DevicesView devices={devices} />
    </>
  )
}
