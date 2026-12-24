import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { sessionExpired, withHttpOnly } from '@/lib/supabase/session-policy'

export async function proxy(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, withHttpOnly(options))
          )
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()
  const path = request.nextUrl.pathname

  // Server-side time limit on a sign-in (session-policy.ts): end it here, so
  // the cookies are cleared, and send the person back to the login page. Only
  // this session ('local'): the account may have a newer one open elsewhere.
  const { data: aal } = user
    ? await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
    : { data: null }
  if (user && sessionExpired(aal?.currentAuthenticationMethods)) {
    await supabase.auth.signOut({ scope: 'local' })
    const url = new URL('/login', request.url)
    url.searchParams.set('expired', '1')
    const redirect = NextResponse.redirect(url)
    supabaseResponse.cookies.getAll().forEach((c) => redirect.cookies.set(c))
    return redirect
  }

  if (!user && !path.startsWith('/login')) {
    return NextResponse.redirect(new URL('/login', request.url))
  }

  if (user && path.startsWith('/login')) {
    return NextResponse.redirect(new URL('/attendance', request.url))
  }

  return supabaseResponse
}

export const config = {
  // Exclude `/api` so route handlers (sign-in, sign-out, SSE streams) handle
  // their own auth and return JSON/status codes instead of being redirected to
  // the HTML login page. Without this, an unauthenticated POST /api/signin gets
  // 307-redirected to /login before the handler can run.
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico|olag-logo.jpg).*)'],
}
