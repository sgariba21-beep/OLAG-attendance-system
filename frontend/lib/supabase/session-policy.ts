// Login rules shared by proxy.ts, dal.ts and api-auth.ts. Plain functions with
// no server-only imports, so the proxy (middleware) can use them too.

import type { UserRole } from './dal'

/**
 * A sign-in lasts at most this long, whatever the browser does. Supabase keeps
 * refreshing a session for as long as its cookie survives, so a copied cookie
 * (or a shared computer someone forgot to sign out of) would otherwise work
 * for weeks. Counted from the last password sign-in, which a token refresh
 * doesn't change. The 10-minute idle sign-out in session-manager.tsx still
 * runs in the browser on top of this.
 */
export const SESSION_MAX_HOURS = 12

export function sessionExpired(lastSignInAt: string | null | undefined, now = Date.now()): boolean {
  if (!lastSignInAt) return false
  const signedIn = Date.parse(lastSignInAt)
  if (Number.isNaN(signedIn)) return false
  return now - signedIn > SESSION_MAX_HOURS * 60 * 60 * 1000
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
