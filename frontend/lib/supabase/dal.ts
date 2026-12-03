import 'server-only'
import { cache } from 'react'
import { redirect } from 'next/navigation'
import { createAuthClient, createAdminClient } from './server'
import { roleNeedsMfa, sessionExpired } from './session-policy'

export type UserRole = 'super_admin' | 'admin' | 'teacher'

/**
 * The signed-in user and their dashboard role, with no two-step check. Only
 * for the /mfa page, which is where someone goes to pass that check. Null
 * when nobody is signed in, the sign-in is too old, or there's no profile.
 */
export const getSignedInAccount = cache(async () => {
  const supabase = await createAuthClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user || sessionExpired(user.last_sign_in_at)) return null

  const { data: profile } = await createAdminClient()
    .from('profiles')
    .select('role, assigned_class')
    .eq('id', user.id)
    .single()
  if (!profile || !profile.role) return null

  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
  return {
    supabase,
    user,
    role: profile.role as UserRole,
    assignedClass: (profile.assigned_class as string | null) ?? null,
    /** 'aal2' once the second step is done in this session. */
    level: aal?.currentLevel ?? null,
  }
})

export const verifySession = cache(async () => {
  const supabase = await createAuthClient()
  const { data: { user }, error } = await supabase.auth.getUser()

  if (error || !user) {
    redirect('/login')
  }
  // The proxy normally ends an over-age sign-in before a page renders; this
  // covers anything that reaches here without passing through it.
  if (sessionExpired(user!.last_sign_in_at)) {
    redirect('/login')
  }

  const admin = createAdminClient()
  const { data: profile } = await admin
    .from('profiles')
    .select('role, assigned_class')
    .eq('id', user!.id)
    .single()

  if (!profile || !profile.role) {
    redirect('/unauthorized')
  }

  const role = profile.role as UserRole
  const assignedClass = profile.assigned_class as string | null ?? null

  // Admins and super admins need the second step (a code from their
  // authenticator app) in this session before anything else; /mfa sets it up
  // the first time and asks for the code after that.
  if (roleNeedsMfa(role)) {
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
    if (aal?.currentLevel !== 'aal2') {
      redirect('/mfa')
    }
  }

  return { user: user!, role, assignedClass }
})

export async function requireRole(...roles: UserRole[]) {
  const session = await verifySession()
  if (!roles.includes(session.role)) {
    redirect('/unauthorized')
  }
  return session
}
