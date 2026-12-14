// POST /api/fire-test/consume — { t }
//
// Spends an emailed link and starts a session. A POST from a button on
// /fire-alarm-test/link, not the GET of the link itself: mail scanners that
// pre-fetch links would otherwise use up a single-use link before the tester
// ever clicked it.

import type { APIRoute } from 'astro';
import { activeTester, FIRETEST_COOKIE, sessionCookie, signSession, verifyLink } from '../../../lib/fire-test/auth.ts';
import { getTesters } from '../../../lib/fire-test/sheet.ts';
import { consumeLink } from '../../../lib/fire-test/store.ts';
import { json, readJson } from '../../../lib/fire-test/http.ts';

export const prerender = false;

const USED = 'That link has already been used or has expired. Ask for a new one.';

export const POST: APIRoute = async ({ request, cookies, url }) => {
  const body = await readJson(request);
  const v = verifyLink(body ? String(body.t ?? '') : null);
  if (!v.ok) return json({ error: v.reason === 'expired' ? 'That link has expired. Ask for a new one.' : USED }, 403);

  try {
    // Still Active now, not just when the link was sent.
    const tester = activeTester(await getTesters(), v.email);
    if (!tester) return json({ error: USED }, 403);
    if (!(await consumeLink(v.jti, v.email))) return json({ error: USED }, 403);

    cookies.set(FIRETEST_COOKIE, signSession({
      email: tester.email, name: tester.name, org: tester.organisation, via: 'email-link',
    }), sessionCookie(url.protocol === 'https:'));
    return json({ ok: true });
  } catch (err) {
    console.error('fire-test/consume: failed', err);
    return json({ error: 'Something went wrong. Please try the link again in a minute.' }, 500);
  }
};
