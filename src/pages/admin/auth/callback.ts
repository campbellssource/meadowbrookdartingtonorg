// Google OAuth callback for /admin.
//
// Verifies the ID token's signature via Google's tokeninfo endpoint rather than
// trusting the response body, checks the hosted domain and the allowlist, then
// issues a short session.

import type { APIRoute } from 'astro';
import { canSignIn, adminHome, signSession, ADMIN_COOKIE, OAUTH_STATE_COOKIE } from '../../../lib/booking/admin-auth.ts';
import { env } from '../../../lib/booking/env.ts';
import { stateMatches, verifyGoogleCode } from '../../../lib/booking/google-signin.ts';

export const prerender = false;

const fail = (why: string) =>
  new Response(null, { status: 302, headers: { Location: `/admin/signin?denied=${why}` } });

export const GET: APIRoute = async ({ url, cookies }) => {
  const code = url.searchParams.get('code');
  const clientId = env('BOOKING_ADMIN_OAUTH_CLIENT_ID');
  const clientSecret = env('BOOKING_ADMIN_OAUTH_CLIENT_SECRET');
  if (!code || !clientId || !clientSecret) return fail('config');

  // The callback must belong to a sign-in this browser started. Compared in
  // constant time and consumed either way, so a state cannot be replayed.
  const expected = cookies.get(OAUTH_STATE_COOKIE)?.value;
  cookies.delete(OAUTH_STATE_COOKIE, { path: '/admin' });
  if (!stateMatches(expected, url.searchParams.get('state'))) return fail('state');

  try {
    const who = await verifyGoogleCode(code, clientId, clientSecret,
      new URL('/admin/auth/callback', url.origin).toString());
    if (!who.ok) return fail(who.why);
    if (who.hd !== 'meadowbrookdartington.org') return fail('not-allowed');
    if (!canSignIn(who.email)) return fail('not-allowed');

    cookies.set(ADMIN_COOKIE, signSession(who.email), {
      httpOnly: true, sameSite: 'lax', path: '/',
      secure: url.protocol === 'https:', maxAge: 12 * 3600,
    });
    return new Response(null, { status: 302, headers: { Location: adminHome(who.email) } });
  } catch (err) {
    console.error('admin: oauth callback failed', err);
    return fail('exchange');
  }
};
