// POST /api/fire-test/link — { email }
//
// Emails a sign-in link to an Active tester. Answers identically whether or not
// the address is listed, rate-limited or broken (no enumeration), like
// /api/booking/find.

import type { APIRoute } from 'astro';
import { rateLimit } from '../../../lib/booking/store.ts';
import { canonicalOrigin } from '../../../lib/booking/env.ts';
import { send } from '../../../lib/booking/email.ts';
import { getTesters } from '../../../lib/fire-test/sheet.ts';
import { recordLink } from '../../../lib/fire-test/store.ts';
import { requestLink, SAME_ANSWER } from '../../../lib/fire-test/service.ts';
import { json, padTo, readJson } from '../../../lib/fire-test/http.ts';

export const prerender = false;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Longer than a normal listed request (Testers read, Firestore, Brevo), so
 *  every answer -- listed, unlisted, rate-limited or failed -- takes about this long. */
const SAME_TIME_MS = 2500;

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const body = await readJson(request);
  if (!body) return json({ error: 'Invalid request.' }, 400);
  const email = String(body.email ?? '').trim().toLowerCase().slice(0, 254);
  if (!EMAIL_RE.test(email)) return json({ error: 'Please enter a valid email address.' }, 400);

  const started = Date.now();
  try {
    const [byEmail, byIp] = await Promise.all([
      rateLimit(`firetest:email:${email}`, 3, 60),
      rateLimit(`firetest:ip:${clientAddress ?? 'unknown'}`, 10, 60),
    ]);
    if (!byEmail.allowed || !byIp.allowed) {
      console.warn('fire-test/link: rate limited', { limited: !byEmail.allowed ? 'email' : 'ip' });
      await padTo(started, SAME_TIME_MS);
      return json({ message: SAME_ANSWER });
    }
    const origin = canonicalOrigin(new URL(request.url).origin);
    const result = await requestLink({ getTesters, recordLink, send }, email, origin);
    console.log('fire-test/link:', result);
  } catch (err) {
    // Logged, but the answer is the same: an error only known addresses can
    // trigger would leak the list.
    console.error('fire-test/link: failed', err);
  }
  await padTo(started, SAME_TIME_MS);
  return json({ message: SAME_ANSWER });
};
