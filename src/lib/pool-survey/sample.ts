// Made-up responses, so the results page can be judged before real ones arrive.
//
// Only ever shown on PR previews and in local development, with a banner saying
// so (see admin/pool-survey.astro). Deterministic: the same seed gives the same
// responses, so a screenshot today matches one tomorrow. Every response goes
// through validate(), so it is shaped exactly like a real one. Each response
// gets a real LSOA from its sector (weighted by that LSOA's postcodes in the
// sector, from the ONS postcode lookup) and that LSOA's real IMD decile.

import { validate } from './validate.ts';
import { imdDecile } from './area.ts';
import type { SurveyResponse } from './store.ts';
import {
  AGE_GROUPS, roster, VISIT_NONE, VISIT_FREQUENCY, FACILITIES, SWIM_NONE, SWIM_FREQUENCY, TRAVEL_DISTANCE,
  WOULD_USE, POOL_NONE, POOL_FREQUENCY, PURPOSES, SWIM_PLACES, NONE_SWIM,
} from './questions.ts';

/** Sector, relative weight, closeness to Meadowbrook (1 = on the doorstep). */
const AREAS: [string, number, number][] = [
  ['TQ9 6', 30, 1], ['TQ9 5', 28, 0.9], ['TQ9 7', 12, 0.7], ['TQ10 9', 6, 0.6],
  ['TQ13 7', 5, 0.4], ['TQ11 0', 5, 0.45], ['TQ6 9', 4, 0.3], ['TQ7 1', 3, 0.25],
  ['TQ12 6', 3, 0.2], ['TQ5 0', 2, 0.2], ['TQ4 7', 3, 0.25], ['TQ3 1', 2, 0.2], ['PL21 0', 3, 0.25],
];

/** LSOAs in each sector, with how many of the sector's postcodes are in each (ONS NSPL, Nov 2026). */
const SECTOR_LSOAS: Record<string, [string, number][]> = {
  'TQ9 6': [['E01020156', 111], ['E01020150', 102], ['E01020193', 32], ['E01020157', 29], ['E01020181', 6]],
  'TQ9 5': [['E01020180', 91], ['E01020183', 87], ['E01020184', 68], ['E01020181', 42], ['E01020182', 35]],
  'TQ9 7': [['E01020188', 105], ['E01020143', 101], ['E01020142', 61], ['E01020184', 5]],
  'TQ10 9': [['E01020176', 61], ['E01020177', 43], ['E01020157', 31], ['E01020143', 25], ['E01020160', 18]],
  'TQ13 7': [['E01020196', 60], ['E01020195', 55], ['E01020197', 43], ['E01020157', 40], ['E01020259', 39], ['E01020193', 11]],
  'TQ11 0': [['E01020199', 55], ['E01020157', 48], ['E01020198', 36], ['E01020197', 18]],
  'TQ6 9': [['E01020152', 103], ['E01020151', 58], ['E01020155', 30], ['E01020154', 23]],
  'TQ7 1': [['E01020169', 104], ['E01020168', 59], ['E01020189', 51]],
  'TQ12 6': [['E01020191', 55], ['E01020237', 48], ['E01020236', 38], ['E01020204', 34], ['E01020193', 29], ['E01020194', 24]],
  'TQ5 0': [['E01015201', 56], ['E01015244', 31], ['E01015245', 31], ['E01015199', 23], ['E01020153', 21]],
  'TQ4 7': [['E01034172', 95], ['E01015198', 38], ['E01015222', 30], ['E01015221', 27], ['E01015190', 23]],
  'TQ3 1': [['E01020170', 62], ['E01015230', 38], ['E01015226', 35], ['E01015224', 25], ['E01015227', 19]],
  'PL21 0': [['E01020160', 116], ['E01020158', 83], ['E01020161', 36], ['E01020164', 35], ['E01020163', 32]],
};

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
    const [sector, , near] = AREAS.find(([, w]) => (x -= w) < 0) ?? AREAS[0];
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
    const lsoas = SECTOR_LSOAS[sector];
    let y = r() * lsoas.reduce((n, [, w]) => n + w, 0);
    const [lsoa] = lsoas.find(([, w]) => (y -= w) < 0) ?? lsoas[0];
    v.answers.lsoaCode = lsoa;
    v.answers.lsoaName = null;
    v.answers.imdDecile = imdDecile(lsoa);
    out.push({
      id: `PS-SAMPLE${i}`,
      submittedAt: new Date(start + Math.floor(r() * 70) * 86_400_000 + Math.floor(r() * 12 + 8) * 3_600_000),
      answers: v.answers,
      sheet: { appended: true, appendedAt: null, attempts: 0, lastError: null },
    });
  }
  return out;
}
