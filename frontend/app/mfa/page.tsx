import { redirect } from 'next/navigation'
import { getSignedInAccount } from '@/lib/supabase/dal'
import { roleNeedsMfa } from '@/lib/supabase/session-policy'
import { MfaForm } from './mfa-form'

// Second sign-in step for admins and super admins (see session-policy.ts).
// verifySession() sends them here until this session has passed it.
export default async function MfaPage() {
  const account = await getSignedInAccount()
  if (!account) redirect('/login')
  if (!roleNeedsMfa(account.role) || account.level === 'aal2') redirect('/attendance')

  const { data: factors } = await account.supabase.auth.mfa.listFactors()
  const verified = (factors?.totp ?? [])[0] ?? null

  return (
    <MfaForm
      mode={verified ? 'challenge' : 'enroll'}
      factorId={verified?.id ?? null}
      email={account.user.email ?? ''}
    />
  )
}
