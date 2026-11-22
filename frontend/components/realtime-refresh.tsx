'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

/**
 * Drop this anywhere in a server-component page to get automatic live updates.
 * It opens one SSE connection, listens for table-change events, and calls
 * router.refresh() so Next.js re-fetches the page's server data.
 *
 * The enrollment page manages its own SSE stream separately — don't add this there.
 */
export function RealtimeRefresh() {
  const router = useRouter()

  useEffect(() => {
    const es = new EventSource('/api/realtime-stream')
    // One event arrives per changed row, so a bulk change (a device deleted
    // with its students and attendance, a promotion) sends hundreds at once.
    // Refresh once when the burst settles, not once per row.
    let timer: ReturnType<typeof setTimeout> | null = null

    es.onmessage = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; router.refresh() }, 400)
    }

    es.onerror = () => {
      // Browser will auto-reconnect; nothing to do
    }

    return () => {
      if (timer) clearTimeout(timer)
      es.close()
    }
  }, [router])

  return null
}
