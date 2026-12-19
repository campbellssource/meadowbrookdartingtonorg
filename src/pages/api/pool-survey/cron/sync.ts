// POST/GET /api/pool-survey/cron/sync -- hourly, from Cloud Scheduler.
//
// Anything saved in Firestore that has not reached the working group's sheet is
// sent again. Idempotent: a row already in the sheet is found by its ID and not
// appended twice. Each new submission also sweeps a few pending rows, so this is
// the backstop rather than the main route.

import type { APIRoute } from 'astro';
import { authoriseCron } from '../../../../lib/booking/cron-auth.ts';
import { firestoreSurveyStore } from '../../../../lib/pool-survey/store.ts';
import { googleSurveySheet, syncPending } from '../../../../lib/pool-survey/sheets.ts';

export const prerender = false;

const handler: APIRoute = async ({ request, url }) => {
  const auth = await authoriseCron(request, `${url.origin}/api/pool-survey/cron/sync`);
  if (!auth.ok) {
    console.warn('cron/pool-survey-sync: refused', auth.reason);
    return new Response('Unauthorised.', { status: 401 });
  }
  try {
    const report = await syncPending(firestoreSurveyStore, googleSurveySheet);
    console.log('cron/pool-survey-sync: done', { ...report, via: auth.via });
    return new Response(JSON.stringify(report), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (err) {
    console.error('cron/pool-survey-sync: failed', err);
    return new Response('Failed.', { status: 500 });
  }
};

export const POST = handler;
export const GET = handler;
