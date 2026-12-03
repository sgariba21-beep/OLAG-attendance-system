import { createHash } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { createAdminClient } from '@/lib/supabase/server'
import { withHttpOnly } from '@/lib/supabase/session-policy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * The caller's IP. On Vercel `x-real-ip` / `x-forwarded-for` are set by the
 * platform from the actual connection, not taken from the client. Locally
 * there is none, and every attempt shares one bucket.
 */
function clientIp(request: NextRequest): string {
  return request.headers.get('x-real-ip')?.trim()
    || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    || 'unknown'
}

export async function POST(request: NextRequest) {
  let email: unknown, password: unknown
  try {
    ({ email, password } = await request.json())
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
  }
  if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
    return NextResponse.json({ error: 'Enter your email and password.' }, { status: 400 })
  }

  // Server-side throttle (20261203120000_signin_throttle): counts failures by
  // email (hashed; the address itself is never stored) and by IP, so a script
  // can't keep guessing the way it could get round the browser's lockout.
  // If the check itself fails, let the attempt through: a database hiccup
  // mustn't lock every member of staff out. Supabase's own limits still apply.
  const admin = createAdminClient()
  const throttle = {
    p_email_hash: createHash('sha256').update(email.trim().toLowerCase()).digest('hex'),
    p_ip: clientIp(request),
  }
  const { data: waitSeconds, error: throttleError } = await admin.rpc('signin_wait_seconds', throttle)
  if (throttleError) {
    console.error(`signin throttle check: ${throttleError.message}`)
  } else if (typeof waitSeconds === 'number' && waitSeconds > 0) {
    const minutes = Math.ceil(waitSeconds / 60)
    return NextResponse.json(
      { error: `Too many failed sign-ins. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` },
      { status: 429, headers: { 'Retry-After': String(waitSeconds) } },
    )
  }

  const response = NextResponse.json({ ok: true })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, withHttpOnly(options))
          )
        },
      },
    },
  )

  const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })

  if (error) {
    if (error.status === 429) {
      return NextResponse.json({ error: 'Too many sign-in attempts. Wait a few minutes and try again.' }, { status: 429 })
    }
    await admin.rpc('signin_failed', throttle)
    // One message for every failure: it mustn't tell a guesser whether the
    // email exists.
    return NextResponse.json({ error: 'Invalid email or password.' }, { status: 400 })
  }

  await admin.rpc('signin_succeeded', throttle)
  return response
}
