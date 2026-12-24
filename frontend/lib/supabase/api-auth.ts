import 'server-only'
import { createAuthClient, createAdminClient } from './server'
import type { UserRole } from './dal'
import { roleNeedsMfa, sessionExpired } from './session-policy'

type ApiAuthResult =
  | { ok: true; userId: string; role: UserRole }
  | { ok: false; response: Response }

/**
 * Role gate for route handlers under app/api. Pages and server actions use
 * requireRole() from dal.ts, which redirects; a route handler has to answer
 * with a status code instead (an EventSource can't follow a redirect to the
 * login page).
 *
 * Same rule as verifySession(): being signed in isn't enough, the account also
 * needs a profiles row with one of `roles`. Signed out -> 401; signed in with
 * no profile or the wrong role -> 403.
 */
export async function requireApiRole(...roles: UserRole[]): Promise<ApiAuthResult> {
  const authClient = await createAuthClient()
  const { data: { user }, error } = await authClient.auth.getUser()
  if (error || !user) {
    return { ok: false, response: new Response('Unauthorized', { status: 401 }) }
  }
  const { data: aal } = await authClient.auth.mfa.getAuthenticatorAssuranceLevel()
  if (sessionExpired(aal?.currentAuthenticationMethods)) {
    return { ok: false, response: new Response('Unauthorized', { status: 401 }) }
  }

  const { data: profile } = await createAdminClient()
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .maybeSingle()

  const role = profile?.role as UserRole | undefined
  if (!role || !roles.includes(role)) {
    return { ok: false, response: new Response('Forbidden', { status: 403 }) }
  }
  // Same two-step rule as verifySession(): an admin who hasn't entered their
  // authenticator code in this session gets nothing.
  if (roleNeedsMfa(role) && aal?.currentLevel !== 'aal2') {
    return { ok: false, response: new Response('Forbidden', { status: 403 }) }
  }

  return { ok: true, userId: user.id, role }
}
