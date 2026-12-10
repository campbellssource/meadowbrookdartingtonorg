// Made-up responses, so the results page can be judged before real ones arrive.
//
// Only ever shown on PR previews and in local development, with a banner saying
// so (see admin/pool-survey.astro). Deterministic: the same seed gives the same
// responses, so a screenshot today matches one tomorrow. Every response goes
// through validate(), so it is shaped exactly like a real one.

import { validate } from './validate.ts';
import type { SurveyResponse } from './store.ts';
import {
  AGE_GROUPS, VISIT_FREQUENCY, FACILITIES, SWIM_FREQUENCY, TRAVEL_DISTANCE, WOULD_USE,
  HOUSEHOLD_FREQUENCY, PURPOSES, BARRIERS,
} from './questions.ts';

/** Sector, relative weight, closeness to Meadowbrook (1 = on the doorstep). */
const AREAS: [string, number, number][] = [
  ['TQ9 6', 30, 1], ['TQ9 5', 28, 0.9], ['TQ9 7', 12, 0.7], ['TQ9 8', 6, 0.6],
  ['TQ13 7', 5, 0.4], ['TQ11 0', 5, 0.45], ['TQ6 9', 4, 0.3], ['TQ7 1', 3, 0.25],
  ['TQ12 6', 3, 0.2], ['TQ5 0', 2, 0.2], ['TQ4 7', 3, 0.25], ['TQ3 1', 2, 0.2], ['PL21 0', 3, 0.25],
];

const COMMENTS = [
  'Learnt to swim there as a child. Would love my kids to do the same.',
  'Please keep it affordable for families.',
  'Early morning lane swimming before work would be brilliant.',
  'Would need accessible changing for my son.',
  'Happy to volunteer to help get it built.',
  'Would come over from Ashburton if there were lessons.',
];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

export function sampleResponses(count = 180, seed = 7): SurveyResponse[] {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
  const some = <T>(xs: readonly T[], p: number) => xs.filter(() => r() < p);
  const total = AREAS.reduce((n, [, w]) => n + w, 0);
  const start = Date.UTC(2027, 0, 6);
  const out: SurveyResponse[] = [];

  for (let i = 0; i < count; i += 1) {
    let x = r() * total;
    const [sector, , near] = AREAS.find(([, w]) => (x -= w) < 0) ?? AREAS[0];
    const visits = r() < 0.25 + 0.65 * near;
    const swims = r() < 0.75;
    const keen = r() < 0.35 + 0.5 * near;
    const kids = r() < 0.5;
    const wouldUse = keen ? pick(WOULD_USE.slice(0, 2)) : pick(WOULD_USE.slice(1));
    const anyone = !wouldUse.startsWith('Definitely not') || r() < 0.3;
    const body = {
      postcode: sector, ageGroup: pick(AGE_GROUPS.slice(1, 8)),
      hasChildren: kids ? 'Yes' : 'No',
      children: { under5: String(Math.floor(r() * 2)), age5to8: String(Math.floor(r() * 2)), age9to12: String(Math.floor(r() * 2)), age13to17: '0' },
      visitsMeadowbrook: visits ? 'Yes' : 'No',
      visitFrequency: pick(VISIT_FREQUENCY), facilities: some(FACILITIES, 0.3),
      swimPlaces: swims ? some(['Local indoor swimming pool', 'Outdoor swimming pool or lido', 'River', 'Sea', 'Swimming pools while on holiday'], 0.4).concat('Sea')
        : ["I don't currently swim"],
      swimFrequency: pick(SWIM_FREQUENCY), travelDistance: pick(TRAVEL_DISTANCE.slice(near > 0.6 ? 1 : 2)),
      wouldUse,
      household: anyone ? ['Me', ...(kids ? ['Children aged 5–8'] : []), ...(r() < 0.4 ? ['Partner'] : [])] : ['No one in my household'],
      householdFrequency: keen ? pick(HOUSEHOLD_FREQUENCY.slice(0, 3)) : pick(HOUSEHOLD_FREQUENCY.slice(2)),
      purposes: some(PURPOSES, kids ? 0.35 : 0.25),
      barriers: some(BARRIERS.slice(0, 7), 0.2),
      comments: r() < 0.12 ? pick(COMMENTS) : '',
      source: pick(['ptfa', 'pool-page', 'qr-market', 'share', '', '', 'our-dartington']),
      startedAt: '1',
    };
    const v = validate(body);
    if (!v.ok) continue;
    out.push({
      id: `PS-SAMPLE${i}`,
      submittedAt: new Date(start + Math.floor(r() * 70) * 86_400_000 + Math.floor(r() * 12 + 8) * 3_600_000),
      answers: v.answers,
      sheet: { appended: true, appendedAt: null, attempts: 0, lastError: null },
    });
  }
  return out;
}
