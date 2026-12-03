'use client'

import { useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { startTotpEnrollment, verifyTotpCode } from './_actions'

type Props = {
  /** enroll = no authenticator yet (first time); challenge = enter its code. */
  mode: 'enroll' | 'challenge'
  factorId: string | null
  email: string
}

type Setup = { factorId: string; qrCode: string; secret: string }

async function signOut() {
  try {
    await fetch('/api/signout', { method: 'POST' })
  } finally {
    window.location.href = '/login'
  }
}

export function MfaForm({ mode, factorId, email }: Props) {
  const [setup, setSetup] = useState<Setup | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const activeFactorId = mode === 'challenge' ? factorId : setup?.factorId ?? null

  async function begin() {
    setBusy(true)
    setError(null)
    const result = await startTotpEnrollment()
    setBusy(false)
    if (result.error !== null) { setError(result.error); return }
    setSetup({ factorId: result.factorId, qrCode: result.qrCode, secret: result.secret })
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault()
    if (!activeFactorId || busy) return
    setBusy(true)
    setError(null)
    const result = await verifyTotpCode(activeFactorId, code)
    if (result.error) {
      setBusy(false)
      setError(result.error)
      setCode('')
      return
    }
    window.location.href = '/attendance'
  }

  const codeForm = (
    <form onSubmit={verify} className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="code">6-digit code</Label>
        <Input
          id="code"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="123456"
          autoFocus
          disabled={busy}
        />
      </div>
      <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
        {busy ? 'Checking…' : 'Continue'}
      </Button>
    </form>
  )

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm bg-card ring-1 ring-foreground/10 rounded-xl p-6 space-y-5">
        <div>
          <h1 className="text-base font-semibold text-foreground">
            {mode === 'challenge' ? 'Two-step sign-in' : 'Set up two-step sign-in'}
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {mode === 'challenge'
              ? `Open your authenticator app and enter the current code for ${email}.`
              : 'Admin accounts need a second step after the password: a 6-digit code from an authenticator app on your phone.'}
          </p>
        </div>

        {mode === 'enroll' && !setup && (
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">
              Install an authenticator app first if you don&apos;t have one (for example Google Authenticator,
              Microsoft Authenticator or Authy).
            </p>
            <Button className="w-full" onClick={begin} disabled={busy}>
              {busy ? 'Preparing…' : 'Set up now'}
            </Button>
          </div>
        )}

        {mode === 'enroll' && setup && (
          <div className="space-y-4 text-sm">
            <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
              <li>In the app, add an account and scan this code.</li>
              <li>Type the 6-digit code the app shows below.</li>
            </ol>
            {/* eslint-disable-next-line @next/next/no-img-element -- an inline SVG data URL from Supabase, nothing to optimise */}
            <img src={setup.qrCode} alt="QR code for your authenticator app" className="mx-auto h-48 w-48 rounded-lg bg-white p-2" />
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">Can&apos;t scan? Enter this key in the app instead:</p>
              <p className="font-mono text-xs break-all select-all rounded-md border bg-muted/50 p-2">{setup.secret}</p>
            </div>
            {codeForm}
          </div>
        )}

        {mode === 'challenge' && codeForm}

        {error && (
          <Alert variant="error">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <p className="text-xs text-muted-foreground">
          Lost your phone? Ask another super admin to reset your two-step sign-in on the Accounts page.{' '}
          <button type="button" onClick={signOut} className="underline hover:text-foreground">Sign out</button>
        </p>
      </div>
    </div>
  )
}
