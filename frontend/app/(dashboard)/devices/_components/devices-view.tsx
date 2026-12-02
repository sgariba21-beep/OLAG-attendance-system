'use client'

import { useState } from 'react'
import { Cpu, KeyRound, Pencil, Trash2 } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { PageHeader } from '@/components/ui/page-header'
import { DeviceDialog } from './device-dialog'
import { DeleteDeviceDialog } from './delete-device-dialog'
import { DeviceKeyDialog } from './device-key-dialog'
import type { DeviceWithKey } from '@/lib/types'

type Props = { devices: DeviceWithKey[] }

export function DevicesView({ devices }: Props) {
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<DeviceWithKey | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<DeviceWithKey | null>(null)
  const [keyTarget, setKeyTarget] = useState<DeviceWithKey | null>(null)
  const [deletedMessage, setDeletedMessage] = useState<string | null>(null)

  function openAdd() { setEditing(null); setDialogOpen(true) }
  function openEdit(device: DeviceWithKey) { setEditing(device); setDialogOpen(true) }
  function openDelete(device: DeviceWithKey) { setDeletedMessage(null); setDeleteTarget(device) }

  const keyed = devices.filter((d) => d.keyFingerprint !== null).length

  const grouped = Object.entries(
    devices.reduce((acc, d) => {
      if (!acc[d.form]) acc[d.form] = []
      acc[d.form].push(d)
      return acc
    }, {} as Record<string, DeviceWithKey[]>)
  ).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))

  return (
    <div className="space-y-4">
      <PageHeader
        title="Devices"
        subtitle={`${devices.length} device${devices.length !== 1 ? 's' : ''} · ${keyed} with their own key`}
        actions={<Button onClick={openAdd}>Add device</Button>}
      />

      {deletedMessage && (
        <Alert variant="success">
          <AlertDescription>{deletedMessage}</AlertDescription>
        </Alert>
      )}

      {devices.length === 0 ? (
        <EmptyState
          icon={Cpu}
          message="No devices yet. Add one to get started."
          action={<Button onClick={openAdd}>Add device</Button>}
        />
      ) : (
        <div className="space-y-3">
          {grouped.map(([form, group]) => (
            <div key={form} className="rounded-xl border bg-muted/30 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold">Form {form}</p>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {group.length} class{group.length !== 1 ? 'es' : ''}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2">
                {group
                  .sort((a, b) => a.class.localeCompare(b.class))
                  .map((d) => (
                    <div
                      key={d.id}
                      className="flex items-center justify-between gap-2 rounded-lg bg-background border px-3 py-2.5"
                    >
                      <span className="text-sm font-medium">{d.class}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => setKeyTarget(d)}
                          title={d.keyFingerprint ? `Own key (${d.keyFingerprint})` : 'Shared secret: set up a key'}
                          className={d.keyFingerprint
                            ? 'text-success-foreground hover:text-foreground transition-colors p-0.5'
                            : 'text-muted-foreground/50 hover:text-foreground transition-colors p-0.5'}
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => openEdit(d)}
                          title="Edit"
                          className="text-muted-foreground hover:text-foreground transition-colors p-0.5"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => openDelete(d)}
                          title="Delete"
                          className="text-muted-foreground hover:text-destructive transition-colors p-0.5"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <DeviceDialog open={dialogOpen} onOpenChange={setDialogOpen} device={editing} />

      {keyTarget && (
        <DeviceKeyDialog
          key={keyTarget.id}
          device={devices.find((d) => d.id === keyTarget.id) ?? keyTarget}
          onClose={() => setKeyTarget(null)}
        />
      )}

      {deleteTarget && (
        <DeleteDeviceDialog
          key={deleteTarget.id}
          device={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onDeleted={(message) => { setDeleteTarget(null); setDeletedMessage(message) }}
        />
      )}
    </div>
  )
}
