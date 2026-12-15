// POST /api/fire-test/submit — the form, as JSON.
//
// Identity and time come from the session and the server, never the body.

import type { APIRoute } from 'astro';
import { send } from '../../../lib/booking/email.ts';
import { getContent } from '../../../lib/fire-test/content.ts';
import { appendResponse, getSettings, withTimeout, DEFAULT_ALERT_EMAIL } from '../../../lib/fire-test/sheet.ts';
import { markSheet, saveTest } from '../../../lib/fire-test/store.ts';
import { submitTest } from '../../../lib/fire-test/service.ts';
import { currentIdentity, json, readJson } from '../../../lib/fire-test/http.ts';
import { londonReadable, CHECKS } from '../../../lib/fire-test/log.ts';

export const prerender = false;

export const POST: APIRoute = async ({ request, cookies }) => {
  const who = await currentIdentity(cookies);
  if (!who) return json({ error: 'Your sign-in has expired. Please reload the page and sign in again.' }, 401);
  const body = await readJson(request);
  if (!body) return json({ error: 'Invalid request.' }, 400);

  const { callPoints } = await getContent();
  // The alert address is in the sheet; if it cannot be read quickly, the default is
  // the right one anyway. Capped short: this runs before the test is saved.
  const alertEmail = await withTimeout(getSettings(), 3000, 'Settings read')
    .then((s) => s.alertEmail).catch(() => DEFAULT_ALERT_EMAIL);

  const r = await submitTest(
    { saveTest, appendResponse, markSheet, send, now: () => new Date() },
    who, body, callPoints, { alertEmail },
  );
  if (!r.ok) return json({ errors: r.errors, error: r.error }, r.status);

  const t = r.test;
  return json({
    ok: true,
    emailedHs: r.emailedHs,
    fault: t.fault,
    recorded: [
      ['When', londonReadable(t.at)],
      ['Call point', `${t.callPointNo} – ${t.callPointLocation}`],
      ['Outcome', t.outcome],
      ['Tested by', `${t.name} (${t.organisation})`],
      ...CHECKS.map(({ key, label }) => [label, t.checks[key] ? 'Yes' : 'No']),
      ...(t.faults ? [['Faults', t.faults]] : []),
      ...(t.actionTaken ? [['Action taken', t.actionTaken]] : []),
    ],
  });
};
