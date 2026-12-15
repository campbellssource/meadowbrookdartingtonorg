// POST/GET /api/fire-test/cron/overdue — daily, from Cloud Scheduler.
//
// Three jobs, one schedule:
//   1. Any test in Firestore that has not reached the sheet is appended
//      (idempotently, by Test ID). This is what makes "a Sheets outage never
//      loses a test" true rather than just "it is in Firestore somewhere".
//   2. If no test has been logged for `overdue_days` (Settings, default 8),
//      email the H&S team once, then every 7 days until one is.
//   3. On Thursdays, remind whoever the Rota tab has down for the call point
//      due tomorrow (unless someone has already tested this week).

import type { APIRoute } from 'astro';
import { authoriseCron } from '../../../../lib/booking/cron-auth.ts';
import { canonicalOrigin } from '../../../../lib/booking/env.ts';
import { send } from '../../../../lib/booking/email.ts';
import { appendResponse, getRota, getSettings } from '../../../../lib/fire-test/sheet.ts';
import { getContent } from '../../../../lib/fire-test/content.ts';
import {
  claimOverdueEmail, claimRotaReminder, claimSheetSync, lastTestedByCallPoint, markOverdueEmailed,
  markRotaReminded, recentTests, markSheet, overdueState, releaseOverdueEmail, releaseRotaReminder,
  unsyncedTests,
} from '../../../../lib/fire-test/store.ts';
import { runDaily } from '../../../../lib/fire-test/service.ts';

export const prerender = false;

const handler: APIRoute = async ({ request, url }) => {
  const auth = await authoriseCron(request, `${url.origin}/api/fire-test/cron/overdue`);
  if (!auth.ok) {
    console.warn('cron/fire-test: refused', auth.reason);
    return new Response('Unauthorised.', { status: 401 });
  }
  try {
    const report = await runDaily({
      unsyncedTests: () => unsyncedTests(), claimSheetSync: (id: string) => claimSheetSync(id), appendResponse, markSheet,
      recentTests: () => recentTests(5), overdueState, claimOverdueEmail, markOverdueEmailed, releaseOverdueEmail,
      getSettings, send,
      now: () => new Date(),
      rota: {
        getRota, callPoints: async () => (await getContent()).callPoints, lastTestedByCallPoint,
        claimRotaReminder, markRotaReminded, releaseRotaReminder,
      },
    }, `${canonicalOrigin(url.origin)}/fire-alarm-test`);
    console.log('cron/fire-test: done', { ...report, via: auth.via });
    return new Response(JSON.stringify(report), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (err) {
    console.error('cron/fire-test: failed', err);
    return new Response('Failed.', { status: 500 });
  }
};

export const POST = handler;
export const GET = handler;
