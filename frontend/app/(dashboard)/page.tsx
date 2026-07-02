import { redirect } from 'next/navigation'
import { requireRole } from '@/lib/supabase/dal'

export default async function DashboardRoot() {
  await requireRole('super_admin', 'admin', 'teacher')
  redirect('/attendance')
}
