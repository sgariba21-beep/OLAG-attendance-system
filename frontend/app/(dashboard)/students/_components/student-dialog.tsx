'use client'

import { useState, useEffect } from 'react'
import { Check, Loader2 } from 'lucide-react'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { createStudent, updateStudent } from '../_actions'
import { createEnrollmentJob, getFreeSlots } from '../../enrollment/_actions'
import type { StudentWithDevice } from '../page'
import type { Device } from '@/lib/types'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  student: StudentWithDevice | null
  devices: Device[]
  /** Enrollment jobs are super-admin only; other roles see the fingers read-only. */
  canEnroll: boolean
}

type EnrollStep = {
  studentId: string
  deviceId: string
  fullname: string
  deviceName: string
}

/** Suggested slots for the fingers not yet enrolled, in order, from the device's lowest free slots. */
function suggestSlots(fin1: number, fin2: number, free: number[]): { fin1: number; fin2: number } {
  const next = [...free]
  const s1 = fin1 ? fin1 : (next.shift() ?? 1)
  const s2 = fin2 ? fin2 : (next.shift() ?? s1)
  return { fin1: s1, fin2: s2 }
}

// ─── inline finger enroll row used in step 2 ────────────────────────────────
type FingerRowProps = {
  label: string
  slot: 'fin1' | 'fin2'
  studentId: string
  deviceId: string
  defaultFid: number
}

function FingerEnrollRow({ label, slot, studentId, deviceId, defaultFid }: FingerRowProps) {
  const [open, setOpen] = useState(false)
  const [fid, setFid] = useState(String(defaultFid))
  const [loading, setLoading] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)

  async function handleEnroll(allowOverwrite = false) {
    const fidNum = parseInt(fid, 10)
    if (!fidNum || fidNum < 1 || fidNum > 127) {
      setError('Enter a slot number between 1 and 127.')
      return
    }
    setLoading(true)
    setError(null)
    setConflict(null)
    const result = await createEnrollmentJob({
      command: 'register',
      device_id: deviceId,
      student_id: studentId,
      finger_slot: slot,
      fid: fidNum,
      allowOverwrite,
    })
    setLoading(false)
    if (result?.error) { setError(result.error); return }
    if (result?.conflict) { setConflict(result.conflict); return }
    setDone(true)
  }

  if (done) {
    return (
      <Alert variant="success">
        <Check className="mt-0.5 size-4 shrink-0" />
        <AlertDescription>
          {label} — job queued (sensor slot {fid}). Tell the student to scan when prompted.
        </AlertDescription>
      </Alert>
    )
  }

  return (
    <div className="space-y-2">
      {!open ? (
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
          + Enroll {label}
        </Button>
      ) : (
        <div className="flex items-center gap-2">
          <span className="text-sm w-20 shrink-0">{label}:</span>
          <Input
            type="number"
            min={1}
            max={127}
            value={fid}
            onChange={(e) => { setFid(e.target.value); setConflict(null) }}
            className="h-8 w-24"
            placeholder="Slot"
          />
          <Button size="sm" onClick={() => void handleEnroll()} disabled={loading}>
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Queue job'}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        </div>
      )}
      {conflict && (
        <Alert variant="warning">
          <AlertDescription>{conflict} Enrolling here replaces that fingerprint.</AlertDescription>
          <div className="flex gap-2 pt-1">
            <Button type="button" size="sm" variant="outline" disabled={loading}
              onClick={() => void handleEnroll(true)}>
              Overwrite slot {fid}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConflict(null)}>
              Pick another slot
            </Button>
          </div>
        </Alert>
      )}
      {error && (
        <Alert variant="error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  )
}

// ─── finger edit row used in edit dialog ─────────────────────────────────────
type FingerEditRowProps = {
  label: string
  slot: 'fin1' | 'fin2'
  fid: number
  studentId: string
  deviceId: string
  defaultFid: number
}

function FingerEditRow({ label, slot, fid, studentId, deviceId, defaultFid }: FingerEditRowProps) {
  const [deleting, setDeleting] = useState(false)
  const [deleted, setDeleted] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  async function handleDelete() {
    setDeleting(true)
    setDeleteError(null)
    const result = await createEnrollmentJob({
      command: 'delete',
      device_id: deviceId,
      student_id: studentId,
      finger_slot: slot,
    })
    setDeleting(false)
    if (result?.error) { setDeleteError(result.error); return }
    setDeleted(true)
  }

  if (fid && !deleted) {
    return (
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <span className="text-sm w-20 shrink-0 text-muted-foreground">{label}</span>
          <span className="tabular-nums text-sm">Slot {fid}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleDelete}
            disabled={deleting}
            className="h-7 px-2 text-xs text-destructive hover:text-destructive ml-auto"
          >
            {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Delete'}
          </Button>
        </div>
        {deleteError && (
          <Alert variant="error">
            <AlertDescription>{deleteError}</AlertDescription>
          </Alert>
        )}
      </div>
    )
  }

  return (
    <FingerEnrollRow
      label={label}
      slot={slot}
      studentId={studentId}
      deviceId={deviceId}
      defaultFid={defaultFid}
    />
  )
}

// ─── read-only finger row for roles that can't queue enrollment jobs ─────────
function FingerStatusRow({ label, fid }: { label: string; fid: number }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-sm w-20 shrink-0 text-muted-foreground">{label}</span>
      <span className="tabular-nums text-sm">{fid ? `Slot ${fid}` : 'Not enrolled'}</span>
    </div>
  )
}

// ─── main dialog ─────────────────────────────────────────────────────────────
const emptyForm = { sid: '', fullname: '', device_id: '' }

export function StudentDialog({ open, onOpenChange, student, devices, canEnroll }: Props) {
  const [form, setForm] = useState(emptyForm)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [enrollStep, setEnrollStep] = useState<EnrollStep | null>(null)
  // The device's lowest free sensor slots, for the device they were looked up for.
  const [freeSlots, setFreeSlots] = useState<{ deviceId: string; fids: number[] } | null>(null)

  useEffect(() => {
    if (open) {
      setError(null)
      setEnrollStep(null)
      setFreeSlots(null)
      setForm(
        student
          ? { sid: student.sid, fullname: student.fullname, device_id: student.device_id }
          : { ...emptyForm, device_id: devices[0]?.id ?? '' }
      )
    }
    // Intentionally omitting `devices` and the full `student` object — we only
    // want to reset when the dialog opens or when a different student is loaded.
    // Including them would cause router.refresh() (triggered by RealtimeRefresh)
    // to re-run this effect mid-flow and wipe the enrollment step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, student?.id])

  // Look up the free slots once per open, for the device the fingers go on:
  // the new student's class, or the edited student's saved class. Two at most,
  // one per finger. The same lookup as the Enrollment page, so masters and
  // queued jobs are left alone.
  const slotDeviceId = canEnroll ? (enrollStep?.deviceId ?? student?.device_id ?? null) : null
  useEffect(() => {
    if (!open || !slotDeviceId) return
    let cancelled = false
    getFreeSlots(slotDeviceId, 2).then((fids) => {
      if (!cancelled) setFreeSlots({ deviceId: slotDeviceId, fids })
    })
    return () => { cancelled = true }
  }, [open, slotDeviceId])
  const slotsReady = slotDeviceId !== null && freeSlots?.deviceId === slotDeviceId
  const findingSlots = <p className="text-xs text-muted-foreground">Finding free sensor slots…</p>

  function set(field: string, value: string) {
    setForm((f) => ({ ...f, [field]: value }))
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!form.device_id) { setError('Please select a class.'); return }

    setLoading(true)
    setError(null)

    if (student) {
      // Edit — pass fin1/fin2 through unchanged (enrollment manages them)
      const result = await updateStudent(student.id, {
        sid: form.sid,
        fullname: form.fullname,
        device_id: form.device_id,
        fin1: student.fin1,
        fin2: student.fin2,
      })
      setLoading(false)
      if (result.error) { setError(result.error); return }
      onOpenChange(false)
    } else {
      // Create — then offer to enroll fingerprints
      const result = await createStudent({ sid: form.sid, fullname: form.fullname, device_id: form.device_id, fin1: 0, fin2: 0 })
      setLoading(false)
      if (result.error) { setError(result.error); return }

      const device = devices.find((d) => d.id === form.device_id)
      setEnrollStep({
        studentId: result.id!,
        deviceId: form.device_id,
        fullname: form.fullname,
        deviceName: device ? `${device.form} ${device.class}` : '',
      })
    }
  }

  // ── step 2: enrollment offer ───────────────────────────────────────────────
  if (enrollStep) {
    const slots = suggestSlots(0, 0, slotsReady ? freeSlots.fids : [])
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Student added</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">
              <span className="font-medium text-foreground">{enrollStep.fullname}</span> has been added to{' '}
              <span className="font-medium text-foreground">{enrollStep.deviceName}</span>.
            </p>
            {canEnroll ? (
              <>
                <p className="text-sm font-medium">Enroll fingerprints now?</p>
                {slotsReady ? (
                  <div className="space-y-3">
                    <FingerEnrollRow
                      label="Finger 1"
                      slot="fin1"
                      studentId={enrollStep.studentId}
                      deviceId={enrollStep.deviceId}
                      defaultFid={slots.fin1}
                    />
                    <FingerEnrollRow
                      label="Finger 2"
                      slot="fin2"
                      studentId={enrollStep.studentId}
                      deviceId={enrollStep.deviceId}
                      defaultFid={slots.fin2}
                    />
                  </div>
                ) : findingSlots}
                <p className="text-xs text-muted-foreground">
                  You can also enroll later: click Edit on the student&apos;s row.
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                A super admin needs to enroll their fingerprints before they can scan in. Until then
                they&apos;ll be marked absent each day.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  // ── step 1: student info form ──────────────────────────────────────────────
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{student ? 'Edit student' : 'Add student'}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <div className="space-y-2">
            <Label htmlFor="fullname">Full name</Label>
            <Input
              id="fullname"
              value={form.fullname}
              onChange={(e) => set('fullname', e.target.value)}
              placeholder="e.g. Jane Doe"
              required
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="sid">School ID</Label>
            <Input
              id="sid"
              value={form.sid}
              onChange={(e) => set('sid', e.target.value)}
              placeholder="e.g. L186"
              required
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="device_id">Class</Label>
            <NativeSelect
              id="device_id"
              value={form.device_id}
              onChange={(e) => set('device_id', e.target.value)}
              required
            >
              <option value="">Select a class…</option>
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.form} {d.class}
                </option>
              ))}
            </NativeSelect>
          </div>

          {student && (() => {
            const slots = suggestSlots(student.fin1 ?? 0, student.fin2 ?? 0, slotsReady ? freeSlots.fids : [])
            return (
              <div className="space-y-2">
                <Label>Fingerprints</Label>
                {canEnroll ? (
                  slotsReady ? (
                    <div className="space-y-2 rounded-lg border p-3">
                      <FingerEditRow
                        label="Finger 1"
                        slot="fin1"
                        fid={student.fin1 ?? 0}
                        studentId={student.id}
                        deviceId={student.device_id}
                        defaultFid={slots.fin1}
                      />
                      <FingerEditRow
                        label="Finger 2"
                        slot="fin2"
                        fid={student.fin2 ?? 0}
                        studentId={student.id}
                        deviceId={student.device_id}
                        defaultFid={slots.fin2}
                      />
                    </div>
                  ) : findingSlots
                ) : (
                  <>
                    <div className="space-y-2 rounded-lg border p-3">
                      <FingerStatusRow label="Finger 1" fid={student.fin1 ?? 0} />
                      <FingerStatusRow label="Finger 2" fid={student.fin2 ?? 0} />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Only a super admin can enroll or delete fingerprints.
                    </p>
                  </>
                )}
              </div>
            )
          })()}

          {error && (
            <Alert variant="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={loading}>
              {loading ? 'Saving…' : student ? 'Save changes' : 'Add student'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
