'use client'

import { useState } from 'react'
import { ShieldCheck, Pencil, Trash2, KeyRound } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { PageHeader } from '@/components/ui/page-header'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import { UserDialog } from './user-dialog'
import { deleteUser, resetUserMfa } from '../_actions'
import { roleNeedsMfa } from '@/lib/supabase/session-policy'
import type { UserRole } from '@/lib/supabase/dal'

export type UserRow = {
  id: string
  email: string
  created_at: string
  role: UserRole
  assigned_class: string | null
  /** Has a confirmed authenticator (two-step sign-in). */
  mfa: boolean
}

const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  admin:       'Admin',
  teacher:     'Teacher',
}

const ROLE_BADGE: Record<UserRole, 'default' | 'secondary' | 'outline'> = {
  super_admin: 'default',
  admin:       'secondary',
  teacher:     'outline',
}

type DeviceOption = { id: string; form: string; class: string }

type Props = {
  users: UserRow[]
  currentUserId: string
  devices: DeviceOption[]
}

export function UsersView({ users, currentUserId, devices }: Props) {
  const [dialogOpen, setDialogOpen]     = useState(false)
  const [editing, setEditing]           = useState<UserRow | null>(null)
  const [confirmTarget, setConfirmTarget] = useState<UserRow | null>(null)
  const [deleting, setDeleting]         = useState(false)
  const [deleteError, setDeleteError]   = useState<string | null>(null)
  const [resetTarget, setResetTarget]   = useState<UserRow | null>(null)
  const [resetting, setResetting]       = useState(false)

  function openAdd() { setEditing(null); setDialogOpen(true) }
  function openEdit(u: UserRow) { setEditing(u); setDialogOpen(true) }

  async function handleDelete() {
    if (!confirmTarget) return
    setDeleting(true)
    setDeleteError(null)
    const result = await deleteUser(confirmTarget.id)
    setDeleting(false)
    if (result.error) {
      setDeleteError(result.error)
      setConfirmTarget(null)
      return
    }
    setConfirmTarget(null)
  }

  async function handleResetMfa() {
    if (!resetTarget) return
    setResetting(true)
    setDeleteError(null)
    const result = await resetUserMfa(resetTarget.id)
    setResetting(false)
    setResetTarget(null)
    if (result.error) setDeleteError(result.error)
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Accounts"
        subtitle={`${users.length} account${users.length !== 1 ? 's' : ''}`}
        actions={<Button onClick={openAdd}>Add account</Button>}
      />

      {users.length === 0 ? (
        <EmptyState
          icon={ShieldCheck}
          message="No accounts yet."
          action={<Button onClick={openAdd}>Add account</Button>}
        />
      ) : (
        <div className="space-y-3">
          <div className="rounded-xl border overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Class</TableHead>
                  <TableHead>2-step</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map((u) => (
                  <TableRow key={u.id}>
                    <TableCell className="font-medium">
                      {u.email}
                      {u.id === currentUserId && (
                        <span className="ml-2 text-xs text-muted-foreground">(you)</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={ROLE_BADGE[u.role]}>
                        {ROLE_LABELS[u.role]}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground text-sm">
                      {u.assigned_class || '—'}
                    </TableCell>
                    <TableCell className="text-sm">
                      {u.mfa
                        ? <span className="text-success-foreground">On</span>
                        : roleNeedsMfa(u.role)
                          ? <span className="text-muted-foreground">At next sign-in</span>
                          : <span className="text-muted-foreground">—</span>}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        {u.mfa && (
                          <button
                            onClick={() => setResetTarget(u)}
                            title="Reset two-step sign-in (lost phone)"
                            className="text-muted-foreground hover:text-foreground transition-colors p-1.5"
                          >
                            <KeyRound className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          onClick={() => openEdit(u)}
                          title="Edit role"
                          className="text-muted-foreground hover:text-foreground transition-colors p-1.5"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => setConfirmTarget(u)}
                          title="Delete account"
                          disabled={u.id === currentUserId}
                          className="text-muted-foreground hover:text-destructive transition-colors p-1.5 disabled:opacity-30 disabled:pointer-events-none"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {deleteError && (
            <Alert variant="error">
              <AlertDescription>{deleteError}</AlertDescription>
            </Alert>
          )}
        </div>
      )}

      <UserDialog open={dialogOpen} onOpenChange={setDialogOpen} user={editing} devices={devices} />

      <ConfirmDialog
        open={resetTarget !== null}
        onOpenChange={(v) => { if (!v) setResetTarget(null) }}
        title="Reset two-step sign-in?"
        description={resetTarget
          ? `${resetTarget.email} loses their current authenticator. At their next sign-in (within 12 hours at most) they set up a new one. Only do this once you're sure it's really them asking (for example, they lost their phone).`
          : ''}
        confirmLabel="Reset"
        loading={resetting}
        onConfirm={handleResetMfa}
      />

      <ConfirmDialog
        open={confirmTarget !== null}
        onOpenChange={(v) => { if (!v) setConfirmTarget(null) }}
        title="Delete account?"
        description={confirmTarget
          ? `This will permanently delete ${confirmTarget.email}. They will immediately lose access.`
          : ''}
        confirmLabel="Delete account"
        loading={deleting}
        onConfirm={handleDelete}
      />
    </div>
  )
}
