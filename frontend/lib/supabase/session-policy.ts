// Login rules shared by proxy.ts, dal.ts and api-auth.ts. Plain functions with
// no server-only imports, so the proxy (middleware) can use them too.

import type { UserRole } from './dal'

/**
 * A sign-in lasts at most this long, whatever the browser does. Supabase keeps
 * refreshing a session for as long as its cookie survives, so a copied cookie
 * (or a shared computer someone forgot to sign out of) would otherwise work
 * for weeks. The 10-minute idle sign-out in session-manager.tsx still runs in
 * the browser on top of this.
 */
export const SESSION_MAX_HOURS = 12

type AuthMethods = readonly (string | { method: string; timestamp: number })[] | null | undefined

/**
 * Is THIS session older than SESSION_MAX_HOURS? Takes the session token's
 * `amr` claim (getAuthenticatorAssuranceLevel().currentAuthenticationMethods):
 * when each sign-in step was passed in this session. A token refresh doesn't
 * change it, and a sign-in somewhere else doesn't touch it -- unlike the
 * account's last_sign_in_at, which every new sign-in moves forward, renewing
 * a copied cookie along with it. Counted from the earliest step (the
 * password), so entering the authenticator code doesn't restart the clock.
 *
 * Call it only after getUser() has accepted the token. No usable time in the
 * token counts as expired: signing in again is the safe answer.
 */
export function sessionExpired(methods: AuthMethods, now = Date.now()): boolean {
  const times = (methods ?? [])
    .map((m) => (typeof m === 'string' ? NaN : Number(m.timestamp)))
    .filter((t) => Number.isFinite(t) && t > 0)
  if (times.length === 0) return true
  return now - Math.min(...times) * 1000 > SESSION_MAX_HOURS * 60 * 60 * 1000
}

/**
 * Roles that must pass a second step (a 6-digit code from an authenticator
 * app, TOTP) after their password. They can change students, terms, holidays,
 * enrollments and accounts, so a guessed or shared password alone mustn't be
 * enough. Teachers only read their own class.
 */
export const MFA_ROLES: readonly UserRole[] = ['super_admin', 'admin']

export function roleNeedsMfa(role: UserRole | null | undefined): boolean {
  return !!role && MFA_ROLES.includes(role)
}

/**
 * Supabase's session cookies are readable by page scripts by default (for a
 * browser-side client, which this app doesn't use: every Supabase call runs
 * on the server). httpOnly keeps them out of reach of any script on the page.
 * Every cookie bridge (server.ts, proxy.ts, api/signin, api/signout) writes
 * through this.
 */
export function withHttpOnly<T extends object>(options: T): T & { httpOnly: true } {
  return { ...options, httpOnly: true }
}

/** New and changed passwords: at least 12 characters, with a letter and a digit. */
export const PASSWORD_MIN_LENGTH = 12

export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return 'Use both letters and numbers.'
  return null
}
