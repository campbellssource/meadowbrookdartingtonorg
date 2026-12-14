// Google OAuth callback for /fire-alarm-test.
//
// Same client and verification as /admin (lib/booking/google-signin.ts), but a
// different door: any @meadowbrookdartington.org account, no allowlist (spec).
// `hd` from the verified token, not the email suffix, is what proves Workspace.

import type { APIRoute } from 'astro';
import { env } from '../../../lib/booking/env.ts';
import { stateMatches, verifyGoogleCode } from '../../../lib/booking/google-signin.ts';
import {
  FIRETEST_COOKIE, FIRETEST_PATH, FIRETEST_STATE_COOKIE, WORKSPACE_DOMAIN, isWorkspaceEmail,
  sessionCookie, signSession,
} from '../../../lib/fire-test/auth.ts';

export const prerender = false;

const back = (denied?: string) => new Response(null, {
  status: 302, headers: { Location: denied ? `${FIRETEST_PATH}?denied=${denied}` : FIRETEST_PATH },
});

export const GET: APIRoute = async ({ url, cookies }) => {
  const code = url.searchParams.get('code');
  const clientId = env('BOOKING_ADMIN_OAUTH_CLIENT_ID');
  const clientSecret = env('BOOKING_ADMIN_OAUTH_CLIENT_SECRET');
  if (!code || !clientId || !clientSecret) return back('config');

  const expected = cookies.get(FIRETEST_STATE_COOKIE)?.value;
  cookies.delete(FIRETEST_STATE_COOKIE, { path: FIRETEST_PATH });
  if (!stateMatches(expected, url.searchParams.get('state'))) return back('state');

  try {
    const who = await verifyGoogleCode(code, clientId, clientSecret,
      new URL(`${FIRETEST_PATH}/auth/callback`, url.origin).toString());
    if (!who.ok) return back(who.why);
    if (who.hd !== WORKSPACE_DOMAIN || !isWorkspaceEmail(who.email)) return back('not-workspace');

    cookies.set(FIRETEST_COOKIE, signSession({ email: who.email, name: who.name ?? '', org: 'DRA', via: 'google' }),
      sessionCookie(url.protocol === 'https:'));
    return back();
  } catch (err) {
    console.error('fire-test: oauth callback failed', err);
    return back('exchange');
  }
};
