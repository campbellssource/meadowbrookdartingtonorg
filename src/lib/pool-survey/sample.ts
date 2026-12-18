// Made-up responses, so the results page can be judged before real ones arrive.
//
// Only ever shown on PR previews and in local development, with a banner saying
// so (see admin/pool-survey.astro). Deterministic: the same seed gives the same
// responses, so a screenshot today matches one tomorrow. Every response goes
// through validate(), so it is shaped exactly like a real one. Areas and
// deprivation deciles are invented too.

import { validate } from './validate.ts';
import type { SurveyResponse } from './store.ts';
import {
  AGE_GROUPS, roster, VISIT_NONE, VISIT_FREQUENCY, FACILITIES, SWIM_NONE, SWIM_FREQUENCY, TRAVEL_DISTANCE,
  WOULD_USE, POOL_NONE, POOL_FREQUENCY, PURPOSES, SWIM_PLACES, NONE_SWIM,
} from './questions.ts';

/** Sector, relative weight, closeness to Meadowbrook (1 = on the doorstep), typical deciles. */
const AREAS: [string, number, number, number[]][] = [
  ['TQ9 6', 30, 1, [6, 7, 8]], ['TQ9 5', 28, 0.9, [3, 4, 5, 6]], ['TQ9 7', 12, 0.7, [6, 7]], ['TQ10 9', 6, 0.6, [6, 7]],
  ['TQ13 7', 5, 0.4, [5, 6]], ['TQ11 0', 5, 0.45, [4, 5]], ['TQ6 9', 4, 0.3, [5, 7]], ['TQ7 1', 3, 0.25, [5, 6]],
  ['TQ12 6', 3, 0.2, [3, 5]], ['TQ5 0', 2, 0.2, [3, 4]], ['TQ4 7', 3, 0.25, [2, 4]], ['TQ3 1', 2, 0.2, [3, 5]], ['PL21 0', 3, 0.25, [6, 8]],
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
  const places = SWIM_PLACES.filter((p) => p !== NONE_SWIM && !p.startsWith('Another'));

  for (let i = 0; i < count; i += 1) {
    let x = r() * total;
    const [sector, , near, deciles] = AREAS.find(([, w]) => (x -= w) < 0) ?? AREAS[0];
    const visits = r() < 0.25 + 0.65 * near;
    const swims = r() < 0.75;
    const keen = r() < 0.35 + 0.5 * near;
    const household = {
      adults: String(1 + Math.floor(r() * 2)),
      under5: String(r() < 0.15 ? 1 : 0), age5to8: String(r() < 0.3 ? 1 + Math.floor(r() * 2) : 0),
      age9to12: String(r() < 0.25 ? 1 : 0), age13to17: String(r() < 0.15 ? 1 : 0),
    };
    const people: Record<string, Record<string, string>> = {};
    for (const p of roster(Object.fromEntries(Object.entries(household).map(([k, v]) => [k, Number(v)])))) {
      people[p.key] = {
        visit: r() < 0.2 ? VISIT_NONE : pick(VISIT_FREQUENCY),
        swim: r() < 0.25 ? SWIM_NONE : pick(SWIM_FREQUENCY),
        pool: keen ? (r() < 0.1 ? POOL_NONE : pick(POOL_FREQUENCY.slice(0, 4))) : (r() < 0.5 ? POOL_NONE : pick(POOL_FREQUENCY.slice(2))),
      };
    }
    const body = {
      postcode: `${sector}${pick(['AB', 'EJ', 'HQ', 'NT', 'RW'])}`, ageGroup: pick(AGE_GROUPS.slice(1, 8)),
      household, people,
      visitsMeadowbrook: visits ? 'Yes' : 'No', facilities: some(FACILITIES, 0.3),
      swimPlaces: swims ? some(places, 0.15).concat('Sea') : [NONE_SWIM],
      travelDistance: pick(TRAVEL_DISTANCE.slice(near > 0.6 ? 1 : 2)),
      wouldUse: keen ? pick(WOULD_USE.slice(0, 2)) : pick(WOULD_USE.slice(1)),
      purposes: some(PURPOSES, 0.3),
      comments: r() < 0.12 ? pick(COMMENTS) : '',
      source: pick(['ptfa', 'pool-page', 'qr-market', 'share', '', '', 'our-dartington']),
      startedAt: '1',
    };
    const v = validate(body);
    if (!v.ok) continue;
    const decile = pick(deciles);
    v.answers.lsoaCode = `E0102${String(Math.floor(r() * 9000) + 1000)}`;
    v.answers.lsoaName = `Sample area ${sector}`;
    v.answers.imdDecile = decile;
    out.push({
      id: `PS-SAMPLE${i}`,
      submittedAt: new Date(start + Math.floor(r() * 70) * 86_400_000 + Math.floor(r() * 12 + 8) * 3_600_000),
      answers: v.answers,
      sheet: { appended: true, appendedAt: null, attempts: 0, lastError: null },
    });
  }
  return out;
}
