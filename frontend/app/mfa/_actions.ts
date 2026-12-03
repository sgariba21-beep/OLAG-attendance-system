'use server'

import { randomBytes } from 'crypto'
import { getSignedInAccount } from '@/lib/supabase/dal'
import { roleNeedsMfa } from '@/lib/supabase/session-policy'

// The second sign-in step for admins and super admins: a 6-digit code from an
// authenticator app (TOTP: Google Authenticator, Microsoft Authenticator,
// Authy, 2FAS...). Supabase Auth keeps the factor and checks the codes; these
// actions run with the person's own session (cookies), never the service role.

async function mfaAccount() {
  const account = await getSignedInAccount()
  if (!account || !roleNeedsMfa(account.role)) return null
  return account
}

export type StartEnrollmentResult =
  | { error: string }
  | { error: null; factorId: string; qrCode: string; secret: string }

/** First-time setup: a new authenticator secret, as a QR code and as text. */
export async function startTotpEnrollment(): Promise<StartEnrollmentResult> {
  const account = await mfaAccount()
  if (!account) return { error: 'Your sign-in has ended. Sign in again.' }
  const { supabase } = account

  const { data: factors, error: listError } = await supabase.auth.mfa.listFactors()
  if (listError) return { error: 'Could not start the setup. Try again.' }
  if ((factors?.totp ?? []).length > 0) {
    return { error: 'An authenticator is already set up for this account. Enter its code instead.' }
  }
  // An earlier setup that was never finished (no code entered) is dropped,
  // so it can't pile up or clash with this one.
  for (const factor of factors?.all ?? []) {
    if (factor.factor_type === 'totp' && factor.status === 'unverified') {
      await supabase.auth.mfa.unenroll({ factorId: factor.id })
    }
  }

  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: 'totp',
    issuer: 'OLAG Attendance',
    friendlyName: `OLAG ${new Date().toISOString().slice(0, 10)} ${randomBytes(2).toString('hex')}`,
  })
  if (error || !data) return { error: 'Could not start the setup. Try again.' }

  const qr = data.totp.qr_code
  return {
    error: null,
    factorId: data.id,
    qrCode: qr.startsWith('data:') ? qr : `data:image/svg+xml;utf-8,${encodeURIComponent(qr)}`,
    secret: data.totp.secret,
  }
}

/**
 * Checks a 6-digit code. On success Supabase upgrades this session to
 * "two-step done" (aal2) and the new session cookies are written here.
 */
export async function verifyTotpCode(factorId: string, code: string): Promise<{ error: string | null }> {
  const account = await mfaAccount()
  if (!account) return { error: 'Your sign-in has ended. Sign in again.' }
  if (typeof factorId !== 'string' || !factorId) return { error: 'Start again from the sign-in page.' }
  const digits = typeof code === 'string' ? code.replace(/\s/g, '') : ''
  if (!/^\d{6}$/.test(digits)) return { error: 'Enter the 6-digit code from your authenticator app.' }

  const { error } = await account.supabase.auth.mfa.challengeAndVerify({ factorId, code: digits })
  if (error) {
    return {
      error: error.status === 429
        ? 'Too many tries. Wait a minute, then enter the newest code.'
        : 'That code didn’t work. Enter the newest code; if it keeps failing, check the time on your phone is set automatically.',
    }
  }
  return { error: null }
}
