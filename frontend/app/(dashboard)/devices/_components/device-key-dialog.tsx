'use client'

import { useState } from 'react'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from '@/components/ui/dialog'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { deviceLabel } from '@/lib/devices'
import { createDeviceKey, removeDeviceKey } from '../_actions'
import type { DeviceWithKey } from '@/lib/types'

type Props = {
  /** Render with key={device.id}: each device starts on its status screen. */
  device: DeviceWithKey
  onClose: () => void
}

/**
 * status         what the device uses now
 *   → confirm    before creating: the device will refuse scans until SETKEY
 *   → created    the key, shown this once, as a ready SETKEY line
 *   → remove     take the key away (the device can send nothing)
 */
type Step =
  | { kind: 'status' }
  | { kind: 'confirm' }
  | { kind: 'created'; key: string; fingerprint: string }
  | { kind: 'remove' }

function formatDate(iso: string) {
  return new Date(iso).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
  }) + ' UTC'
}

export function DeviceKeyDialog({ device, onClose }: Props) {
  const [step, setStep] = useState<Step>({ kind: 'status' })
  const [atDevice, setAtDevice] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const label = deviceLabel(device)
  const hasKey = device.keyFingerprint !== null

  function close() {
    if (!busy) onClose()
  }

  async function handleCreate() {
    setBusy(true)
    setError(null)
    const result = await createDeviceKey(device.id)
    setBusy(false)
    if (result.error !== null) { setError(result.error); return }
    setStep({ kind: 'created', key: result.key, fingerprint: result.fingerprint })
  }

  async function handleRemove() {
    setBusy(true)
    setError(null)
    const result = await removeDeviceKey(device.id)
    setBusy(false)
    if (result.error) { setError(result.error); return }
    onClose()
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      setError('Copy failed. Select the line and copy it by hand.')
    }
  }

  const errorAlert = error && (
    <Alert variant="error">
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  )

  return (
    <Dialog open onOpenChange={(v) => { if (!v) close() }}>
      <DialogContent className="sm:max-w-lg">
        {step.kind === 'status' && (
          <>
            <DialogHeader>
              <DialogTitle>{label}: device key</DialogTitle>
              <DialogDescription>
                {hasKey
                  ? 'This device has its own key.'
                  : 'This device has no key yet. Until it gets one, it records scans but can’t send them.'}
              </DialogDescription>
            </DialogHeader>
            {hasKey && (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-muted-foreground">Fingerprint</dt>
                <dd className="font-mono">{device.keyFingerprint}</dd>
                {device.keySetAt && (
                  <>
                    <dt className="text-muted-foreground">Set</dt>
                    <dd>{formatDate(device.keySetAt)}</dd>
                  </>
                )}
                {device.setupPassword && (
                  <>
                    <dt className="text-muted-foreground">Setup Wi-Fi password</dt>
                    <dd className="font-mono select-all">{device.setupPassword}</dd>
                  </>
                )}
              </dl>
            )}
            <p className="text-sm text-muted-foreground">
              {hasKey
                ? 'Typing KEYINFO in the device’s Serial Monitor prints its fingerprint; it should match the one above. The setup Wi-Fi password is what to type when you join Attendance-Setup after opening the device’s setup page with the master finger (firmware 1.15.0 or newer; older firmware still uses the default).'
                : 'With its own key, a device can only log its own students, and a key copied out of one device can’t be used for any other class.'}
            </p>
            {errorAlert}
            <DialogFooter>
              {hasKey && (
                <Button variant="outline" onClick={() => { setError(null); setStep({ kind: 'remove' }) }}>
                  Remove key…
                </Button>
              )}
              <Button onClick={() => { setError(null); setAtDevice(false); setStep({ kind: 'confirm' }) }}>
                {hasKey ? 'Replace key…' : 'Set up key…'}
              </Button>
            </DialogFooter>
          </>
        )}

        {step.kind === 'confirm' && (
          <>
            <DialogHeader>
              <DialogTitle>{hasKey ? 'Replace' : 'Set up'} the key for {label}?</DialogTitle>
              <DialogDescription>
                Do this standing at the device, with a laptop and USB cable ready.
              </DialogDescription>
            </DialogHeader>
            <Alert variant="warning">
              <AlertDescription>
                As soon as the key is created, this device&apos;s scans are refused until you enter the key on it.
                They aren&apos;t lost: they wait on the device (its screen shows AUTH FAIL) and go through once the key is in.
              </AlertDescription>
            </Alert>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={atDevice}
                onChange={(e) => setAtDevice(e.target.checked)}
              />
              <span>
                The device runs firmware <span className="font-medium">1.14.0 or newer</span> (older firmware has no SETKEY command)
                and I&apos;m connected to it by USB now.
              </span>
            </label>
            {errorAlert}
            <DialogFooter>
              <Button variant="outline" onClick={() => setStep({ kind: 'status' })} disabled={busy}>Back</Button>
              <Button onClick={handleCreate} disabled={busy || !atDevice}>
                {busy ? 'Creating…' : 'Create key'}
              </Button>
            </DialogFooter>
          </>
        )}

        {step.kind === 'created' && (
          <>
            <DialogHeader>
              <DialogTitle>Enter this key on {label}</DialogTitle>
              <DialogDescription>
                This is the only time the key is shown. If you close this before it&apos;s entered, just set up a new one.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <pre className="whitespace-pre-wrap break-all rounded-lg border bg-muted/50 p-3 font-mono text-xs select-all">
                {`SETKEY ${step.key}`}
              </pre>
              <Button variant="outline" size="sm" onClick={() => copy(`SETKEY ${step.key}`)}>
                {copied ? 'Copied' : 'Copy line'}
              </Button>
            </div>
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              <li>Arduino IDE → Serial Monitor at <span className="font-medium">115200</span> baud, line ending <span className="font-medium">Newline</span>.</li>
              <li>Paste the line above and press Enter.</li>
              <li>
                The device answers <span className="font-mono">Key saved. Fingerprint: {step.fingerprint}</span>.
                If the fingerprint differs, the line was changed while pasting: send it again.
              </li>
              <li>Scan a finger: the screen should say PRESENT, not AUTH FAIL.</li>
            </ol>
            {errorAlert}
            <DialogFooter>
              <Button onClick={onClose}>Done</Button>
            </DialogFooter>
          </>
        )}

        {step.kind === 'remove' && (
          <>
            <DialogHeader>
              <DialogTitle>Remove the key for {label}?</DialogTitle>
              <DialogDescription>
                The device can&apos;t send anything until it gets a new key: its scans wait on it. Use this for a
                device that&apos;s being retired, or if its key may have been copied (then set up a new one).
              </DialogDescription>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              Also type <span className="font-mono">CLEARKEY</span> in the device&apos;s Serial Monitor, or it keeps sending the removed key.
            </p>
            {errorAlert}
            <DialogFooter>
              <Button variant="outline" onClick={() => setStep({ kind: 'status' })} disabled={busy}>Back</Button>
              <Button variant="destructive" onClick={handleRemove} disabled={busy}>
                {busy ? 'Removing…' : 'Remove key'}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
