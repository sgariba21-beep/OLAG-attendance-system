'use client'

import { useEffect, useState } from 'react'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from '@/components/ui/dialog'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { confirmsDevice, deviceLabel } from '@/lib/devices'
import { deleteDevice, deleteDeviceCascade, getDeviceLinks, type DeviceLinks } from '../_actions'
import type { Device } from '@/lib/types'

type Props = {
  /** The device to delete. Render with key={device.id}: each device starts the steps afresh. */
  device: Device
  onClose: () => void
  onDeleted: (message: string) => void
}

/**
 * checking → empty    nothing linked: one ordinary confirmation
 *          → linked   1st confirmation: what would be deleted with the device
 *          → final    2nd confirmation: type the device's name
 */
type Step =
  | { kind: 'checking' }
  | { kind: 'empty' }
  | { kind: 'linked'; links: DeviceLinks }
  | { kind: 'final'; links: DeviceLinks }

const n = (v: number) => v.toLocaleString()
const plural = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`

function hasLinks(l: DeviceLinks) {
  return l.students + l.attendance + l.enrollmentJobs + l.otherAttendance > 0
}

/** "42 students, 3,100 attendance records and 12 enrollment jobs" — only the parts that aren't zero. */
function summary(l: { students: number; attendance: number; enrollmentJobs: number }) {
  const parts = [
    l.students > 0 && plural(l.students, 'student', 'students'),
    l.attendance > 0 && plural(l.attendance, 'attendance record', 'attendance records'),
    l.enrollmentJobs > 0 && plural(l.enrollmentJobs, 'enrollment job', 'enrollment jobs'),
  ].filter(Boolean) as string[]
  if (parts.length <= 1) return parts[0] ?? ''
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

export function DeleteDeviceDialog({ device, onClose, onDeleted }: Props) {
  const [step, setStep] = useState<Step>({ kind: 'checking' })
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Find out what's linked to it.
  useEffect(() => {
    let stale = false
    getDeviceLinks(device.id).then((r) => {
      if (stale) return
      if (r.error || !r.links) { setError(r.error ?? 'Could not check this device.'); return }
      setStep(hasLinks(r.links) ? { kind: 'linked', links: r.links } : { kind: 'empty' })
    })
    return () => { stale = true }
  }, [device.id])

  const label = deviceLabel(device)

  function close() {
    if (!busy) onClose()
  }

  async function handleSimpleDelete() {
    setBusy(true)
    setError(null)
    const result = await deleteDevice(device.id)
    if (result.linked) {
      // Something was linked after the check (a student added, a scan logged): show it.
      const r = await getDeviceLinks(device.id)
      setBusy(false)
      if (r.links && hasLinks(r.links)) { setStep({ kind: 'linked', links: r.links }); return }
      setError(r.error ?? result.error)
      return
    }
    setBusy(false)
    if (result.error) { setError(result.error); return }
    onDeleted(`Deleted the ${label} device.`)
  }

  async function handleCascadeDelete(e: React.FormEvent) {
    e.preventDefault()
    if (!confirmsDevice(typed, device)) return
    setBusy(true)
    setError(null)
    const result = await deleteDeviceCascade(device.id, typed)
    setBusy(false)
    if (result.error || !result.deleted) { setError(result.error ?? 'The delete did not finish.'); return }
    const d = result.deleted
    const what = summary(d)
    const kept = d.otherAttendance > 0
      ? ` Kept ${plural(d.otherAttendance, 'attendance record', 'attendance records')} of students now in other classes.`
      : ''
    onDeleted(`Deleted the ${label} device${what ? ` with ${what}` : ''}.${kept}`)
  }

  const errorAlert = error && (
    <Alert variant="error">
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  )

  return (
    <Dialog open onOpenChange={(v) => { if (!v) close() }}>
      <DialogContent className="sm:max-w-md">
        {step.kind === 'checking' && (
          <>
            <DialogHeader>
              <DialogTitle>Delete device?</DialogTitle>
              <DialogDescription>
                {error ? `Couldn't check what's linked to ${label}.` : `Checking what's linked to ${label}…`}
              </DialogDescription>
            </DialogHeader>
            {errorAlert}
            <DialogFooter>
              <Button variant="outline" onClick={close}>Cancel</Button>
              <Button variant="destructive" disabled>Delete device</Button>
            </DialogFooter>
          </>
        )}

        {step.kind === 'empty' && (
          <>
            <DialogHeader>
              <DialogTitle>Delete device?</DialogTitle>
              <DialogDescription>
                This will permanently delete the {label} device. No students, attendance records or enrollment jobs are linked to it.
              </DialogDescription>
            </DialogHeader>
            {errorAlert}
            <DialogFooter>
              <Button variant="outline" onClick={close} disabled={busy}>Cancel</Button>
              <Button variant="destructive" onClick={handleSimpleDelete} disabled={busy}>
                {busy ? 'Please wait…' : 'Delete device'}
              </Button>
            </DialogFooter>
          </>
        )}

        {step.kind === 'linked' && (
          <>
            <DialogHeader>
              <DialogTitle>{label} has data linked to it</DialogTitle>
              <DialogDescription>
                {summary(step.links)
                  ? 'Deleting this device also permanently deletes:'
                  : 'No students or enrollment jobs are linked to it, so nothing else is deleted with it.'}
              </DialogDescription>
            </DialogHeader>
            {summary(step.links) && (
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {step.links.students > 0 && (
                  <li><span className="font-semibold tabular-nums">{n(step.links.students)}</span> {step.links.students === 1 ? 'student' : 'students'} in this class</li>
                )}
                {step.links.attendance > 0 && (
                  <li><span className="font-semibold tabular-nums">{n(step.links.attendance)}</span> attendance {step.links.attendance === 1 ? 'record' : 'records'} of {step.links.students === 1 ? 'that student' : 'those students'}</li>
                )}
                {step.links.enrollmentJobs > 0 && (
                  <li><span className="font-semibold tabular-nums">{n(step.links.enrollmentJobs)}</span> enrollment {step.links.enrollmentJobs === 1 ? 'job' : 'jobs'}</li>
                )}
              </ul>
            )}
            {step.links.otherAttendance > 0 && (
              <p className="text-sm text-muted-foreground">
                {step.links.otherAttendance === 1
                  ? '1 attendance record taken on this device by a student now in another class is kept, with no class shown.'
                  : `${n(step.links.otherAttendance)} attendance records taken on this device by students now in other classes are kept, with no class shown.`}
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              {step.links.students > 0 && 'To keep the students and their history, move them to another class on the Students page first. '}
              Fingerprints stay on the device&apos;s sensor; if the device will be reused, send it a Clear all from Enrollment before deleting.
            </p>
            {errorAlert}
            <DialogFooter>
              <Button variant="outline" onClick={close}>Cancel</Button>
              <Button variant="destructive" onClick={() => { setError(null); setTyped(''); setStep({ kind: 'final', links: step.links }) }}>
                Delete with linked data…
              </Button>
            </DialogFooter>
          </>
        )}

        {step.kind === 'final' && (
          <form onSubmit={handleCascadeDelete} className="contents">
            <DialogHeader>
              <DialogTitle>Delete permanently?</DialogTitle>
              <DialogDescription>
                {summary(step.links)
                  ? <>This can&apos;t be undone. The {label} device and its {summary(step.links)} will be deleted.</>
                  : <>This can&apos;t be undone. The {label} device will be deleted.</>}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="confirm-device">
                <span>Type <span className="font-semibold">{label}</span> to confirm</span>
              </Label>
              <Input
                id="confirm-device"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={label}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                disabled={busy}
              />
            </div>
            {errorAlert}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => { setError(null); setStep({ kind: 'linked', links: step.links }) }}
                disabled={busy}
              >
                Back
              </Button>
              <Button type="submit" variant="destructive" disabled={busy || !confirmsDevice(typed, device)}>
                {busy ? 'Deleting…' : 'Delete everything'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
