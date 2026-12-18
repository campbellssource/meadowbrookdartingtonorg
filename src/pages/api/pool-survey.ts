// POST /api/pool-survey -- one survey response.
//
// Saved to Firestore, then copied to the working group's sheet before replying
// (Cloud Run throttles the CPU once a response is sent, so "after" would mean
// "eventually, maybe"). A sheet failure does not fail the request: the response
// is safe in Firestore and the next sync -- the next submission, or the hourly
// job -- sends it.
//
// The full postcode is used once, here, to find the respondent's area and its
// deprivation decile (lib/pool-survey/area.ts), and is never stored or logged.
//
// Takes JSON from the page's script. A form post (no JavaScript) also works on
// the live site; it is redirected to the thank-you page or back with ?error=1.

import type { APIRoute } from 'astro';
import { validate } from '../../lib/pool-survey/validate.ts';
import { isClosed } from '../../lib/pool-survey/questions.ts';
import { firestoreSurveyStore, newResponseId, newSync } from '../../lib/pool-survey/store.ts';
import type { SurveyStore } from '../../lib/pool-survey/store.ts';
import { googleSurveySheet, syncResponse, syncPending } from '../../lib/pool-survey/sheets.ts';
import type { SurveySheetsApi } from '../../lib/pool-survey/sheets.ts';
import { rateLimitLocal } from '../../lib/booking/cache.ts';
import { lookupArea } from '../../lib/pool-survey/area.ts';

export const prerender = false;

/**
 * Per address per hour. High, because a market stall or an after-school session
 * may put many people through one tablet on one connection.
 */
const PER_HOUR = 60;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

/**
 * Form posts arrive flat: repeated keys for ticked boxes, household[adults] for
 * counts, people[adults-1][visit] for per-person answers.
 */
export function fromForm(form: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = { household: {}, people: {} };
  const multi = new Set(['facilities', 'swimPlaces', 'purposes']);
  for (const [key, value] of form.entries()) {
    if (typeof value !== 'string') continue;
    const hh = /^household\[(\w+)\]$/.exec(key);
    const person = /^people\[([\w-]+)\]\[(\w+)\]$/.exec(key);
    if (hh) (out.household as Record<string, string>)[hh[1]] = value;
    else if (person) {
      const people = out.people as Record<string, Record<string, string>>;
      (people[person[1]] ??= {})[person[2]] = value;
    } else if (multi.has(key)) out[key] = [...((out[key] as string[]) ?? []), value];
    else out[key] = value;
  }
  return out;
}

export async function handle(
  request: Request, clientAddress: string | undefined,
  store: SurveyStore = firestoreSurveyStore, sheets: SurveySheetsApi = googleSurveySheet,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  const isForm = !(request.headers.get('content-type') ?? '').includes('application/json');
  const done = (ok: boolean) => isForm
    ? new Response(null, { status: 303, headers: { Location: ok ? '/pool-survey/thank-you' : '/pool-survey?error=1' } })
    : json(ok ? 200 : 500, ok ? { ok: true } : { ok: false, error: 'Sorry, something went wrong saving your answers. Please try again in a minute.' });

  if (isClosed()) return isForm ? done(false) : json(410, { ok: false, error: 'This survey has closed. Thank you for your interest.' });

  let body: Record<string, unknown>;
  try {
    body = isForm ? fromForm(await request.formData()) : await request.json();
  } catch {
    return json(400, { ok: false, error: 'Could not read the form.' });
  }
  if (!body || typeof body !== 'object') return json(400, { ok: false, error: 'Could not read the form.' });

  if (clientAddress && !rateLimitLocal(`pool-survey:${clientAddress}`, PER_HOUR, 60)) {
    console.warn('pool-survey: rate limit hit', { clientAddress });
    return json(429, { ok: false, error: 'Lots of responses from this connection. Please try again in a little while.' });
  }

  const result = validate(body);
  if (!result.ok && 'bot' in result) return done(true); // told it worked; nothing stored
  if (!result.ok) return isForm ? done(false) : json(422, { ok: false, errors: result.errors });

  const answers = result.answers;
  const area = await lookupArea(result.fullPostcode, fetchFn);
  if (area.status === 'not-found') {
    const error = "We couldn't find that postcode. Please check it.";
    return isForm ? done(false) : json(422, { ok: false, errors: { postcode: error } });
  }
  if (area.status === 'found') {
    answers.lsoaCode = area.lsoaCode;
    answers.lsoaName = area.lsoaName;
    answers.imdDecile = area.imdDecile;
  } else {
    // Saved without the area rather than lost. Never logs the postcode.
    console.warn('pool-survey: area lookup failed; saving without it', { reason: area.message });
  }

  const id = newResponseId();
  try {
    await store.create({ id, submittedAt: new Date(), answers, sheet: newSync() });
  } catch (err) {
    console.error('pool-survey: could not save', err);
    return done(false);
  }

  // Best effort. If this one reached the sheet, the sheet is up, so sweep up
  // any earlier ones that did not -- this is usually what clears a backlog.
  const outcome = await syncResponse(store, sheets, id);
  if (outcome === 'synced') await syncPending(store, sheets, 10).catch(() => undefined);

  return done(true);
}

export const POST: APIRoute = ({ request, clientAddress }) => {
  let address: string | undefined;
  try { address = clientAddress; } catch { address = undefined; }
  return handle(request, address);
};
