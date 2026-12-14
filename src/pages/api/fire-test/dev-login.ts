// POST /api/fire-test/dev-login — { email } — local development only.
//
// Same gate as /api/admin/dev-login: refused outright when NODE_ENV=production.
// A Workspace address signs in as Google; anything else must be an Active tester.

import type { APIRoute } from 'astro';
import { devLoginAllowed } from '../../../lib/booking/admin-auth.ts';
import { activeTester, FIRETEST_COOKIE, isWorkspaceEmail, sessionCookie, signSession } from '../../../lib/fire-test/auth.ts';
import { getTesters } from '../../../lib/fire-test/sheet.ts';
import { json, readJson } from '../../../lib/fire-test/http.ts';

export const prerender = false;

export const POST: APIRoute = async ({ request, cookies, url }) => {
  if (!devLoginAllowed()) return new Response('Not found.', { status: 404 });
  const body = await readJson(request);
  const email = String(body?.email ?? '').trim().toLowerCase();
  if (isWorkspaceEmail(email)) {
    cookies.set(FIRETEST_COOKIE, signSession({ email, name: email.split('@')[0], org: 'DRA', via: 'google' }), sessionCookie(url.protocol === 'https:'));
    return json({ ok: true });
  }
  const t = activeTester(await getTesters(), email);
  if (!t) return json({ error: 'Not an Active tester on the sheet.' }, 403);
  cookies.set(FIRETEST_COOKIE, signSession({ email: t.email, name: t.name, org: t.organisation, via: 'email-link' }), sessionCookie(url.protocol === 'https:'));
  return json({ ok: true });
};
