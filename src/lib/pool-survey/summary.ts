// Survey responses -> the numbers on /admin/pool-survey.
//
// Pure, so it is tested without a database. Mirrors the research plan's two
// questions: who Meadowbrook reaches now (visitors, by area), and who a pool
// would bring (would use it, likely regulars). Frequencies are counted per
// person, as the working group asked, not per household.

import {
  AGE_GROUPS, VISIT_NONE, VISIT_FREQUENCY, FACILITIES, SWIM_PLACES, SWIM_NONE, SWIM_FREQUENCY,
  TRAVEL_DISTANCE, WOULD_USE, POOL_NONE, POOL_FREQUENCY, PURPOSES, isWeeklyOrMore,
} from './questions.ts';
import type { SurveyResponse } from './store.ts';

export interface SectorRow {
  sector: string;
  district: string;
  total: number;
  /** Responses where someone visits Meadowbrook now: the existing catchment. */
  visitors: number;
  /** "Yes, definitely" or "Yes, probably". */
  wouldUse: number;
  /** Would use it, and someone in the household weekly or more. */
  likelyRegular: number;
  /** Living in an LSOA in England's 30% most deprived (IMD deciles 1–3). */
  deprived: number;
}

/** The same counts by LSOA (the small area the full postcode was looked up to). */
export interface AreaRow {
  code: string;
  name: string | null;
  imdDecile: number | null;
  total: number;
  visitors: number;
  wouldUse: number;
  likelyRegular: number;
  deprived: number;
}

export interface Tally { label: string; count: number }
export interface Question { key: string; title: string; base: string; of: number; tallies: Tally[]; unit: 'responses' | 'people' }

export interface Summary {
  total: number;
  people: number;
  visitors: number;
  wouldUse: number;
  likelyRegular: number;
  peopleWeeklyPool: number;
  peopleAnyPool: number;
  withChildren: number;
  children: number;
  /** Responses from the 30% most deprived areas of England (deciles 1–3). */
  mostDeprived: number;
  areaKnown: number;
  firstAt: Date | null;
  lastAt: Date | null;
  sectors: SectorRow[];
  areas: AreaRow[];
  /** Responses saved without an area (postcodes.io was down at the time). */
  areaUnknown: number;
  questions: Question[];
  others: { question: string; text: string }[];
  comments: { at: Date; sector: string; text: string }[];
  /** Answers saved under an earlier version of the survey, not counted here. */
  olderVersion: number;
}

export interface Range { from?: string | null; to?: string | null }

/** yyyy-mm-dd in London, for comparing with the date filter. */
const londonDate = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(d);

export function inRange(r: SurveyResponse, range: Range): boolean {
  const day = londonDate(new Date(r.submittedAt));
  if (range.from && day < range.from) return false;
  if (range.to && day > range.to) return false;
  return true;
}

/** Counts in the order the survey offers them, plus anything not in that list at the end, biggest first. */
function tally(values: string[], order: readonly string[]): Tally[] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const known = order.map((label) => ({ label, count: counts.get(label) ?? 0 }));
  const extra = [...counts].filter(([l]) => !order.includes(l)).map(([label, count]) => ({ label, count }))
    .sort((x, y) => y.count - x.count);
  return [...known, ...extra];
}

const YES = ['Yes, definitely', 'Yes, probably'];
const DECILES = ['1 (most deprived)', '2', '3', '4', '5', '6', '7', '8', '9', '10 (least deprived)'];
const decileLabel = (d: number | null) => (d === null ? 'Not known' : DECILES[d - 1]);

export function summarise(all: SurveyResponse[], range: Range = {}): Summary {
  // v1 test answers (before the per-person questions) have no `people`; they
  // would only exist on previews, and are left out rather than miscounted.
  const current = all.filter((r) => Array.isArray(r.answers?.people));
  const rs = current.filter((r) => inRange(r, range))
    .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());
  const a = rs.map((r) => r.answers);
  const people = a.flatMap((x) => x.people);

  const bySector = new Map<string, SectorRow>();
  for (const x of a) {
    const row = bySector.get(x.postcodeSector)
      ?? { sector: x.postcodeSector, district: x.postcodeDistrict, total: 0, visitors: 0, wouldUse: 0, likelyRegular: 0, deprived: 0 };
    row.total += 1;
    if (x.visitsMeadowbrook) row.visitors += 1;
    if (YES.includes(x.wouldUse)) row.wouldUse += 1;
    if (x.likelyRegular) row.likelyRegular += 1;
    if (x.imdDecile !== null && x.imdDecile <= 3) row.deprived += 1;
    bySector.set(x.postcodeSector, row);
  }

  const byArea = new Map<string, AreaRow>();
  for (const x of a) {
    if (!x.lsoaCode) continue;
    const row = byArea.get(x.lsoaCode)
      ?? { code: x.lsoaCode, name: x.lsoaName, imdDecile: x.imdDecile, total: 0, visitors: 0, wouldUse: 0, likelyRegular: 0, deprived: 0 };
    row.name ??= x.lsoaName;
    row.total += 1;
    if (x.visitsMeadowbrook) row.visitors += 1;
    if (YES.includes(x.wouldUse)) row.wouldUse += 1;
    if (x.likelyRegular) row.likelyRegular += 1;
    if (x.imdDecile !== null && x.imdDecile <= 3) row.deprived += 1;
    byArea.set(x.lsoaCode, row);
  }

  const visitorHouseholds = a.filter((x) => x.visitsMeadowbrook);
  const swimmingHouseholds = a.filter((x) => x.travelDistance !== null);
  const usingHouseholds = a.filter((x) => x.people.some((p) => p.pool !== POOL_NONE));
  const visitPeople = people.filter((p) => p.visit !== null);
  const swimPeople = people.filter((p) => p.swim !== null);

  const q = (key: string, title: string, base: string, of: number, values: string[], order: readonly string[], unit: Question['unit'] = 'responses'): Question =>
    ({ key, title, base, of, tallies: tally(values, order), unit });

  const others: Summary['others'] = [];
  for (const x of a) {
    if (x.facilitiesOther) others.push({ question: 'Meadowbrook: other', text: x.facilitiesOther });
    if (x.swimPlacesOther) others.push({ question: 'Swims: somewhere else', text: x.swimPlacesOther });
    if (x.purposesOther) others.push({ question: 'Would use it for: other', text: x.purposesOther });
  }

  return {
    total: a.length,
    people: people.length,
    visitors: visitorHouseholds.length,
    wouldUse: a.filter((x) => YES.includes(x.wouldUse)).length,
    likelyRegular: a.filter((x) => x.likelyRegular).length,
    peopleWeeklyPool: people.filter((p) => isWeeklyOrMore(p.pool)).length,
    peopleAnyPool: people.filter((p) => p.pool !== POOL_NONE).length,
    withChildren: a.filter((x) => x.people.some((p) => p.band !== 'adults')).length,
    children: people.filter((p) => p.band !== 'adults').length,
    mostDeprived: a.filter((x) => x.imdDecile !== null && x.imdDecile <= 3).length,
    areaKnown: a.filter((x) => x.imdDecile !== null).length,
    firstAt: rs[0]?.submittedAt ? new Date(rs[0].submittedAt) : null,
    lastAt: rs.at(-1)?.submittedAt ? new Date(rs.at(-1)!.submittedAt) : null,
    sectors: [...bySector.values()].sort((x, y) => y.total - x.total || x.sector.localeCompare(y.sector)),
    areas: [...byArea.values()].sort((x, y) => y.total - x.total || x.code.localeCompare(y.code)),
    areaUnknown: a.filter((x) => !x.lsoaCode).length,
    questions: [
      q('wouldUse', 'Would use a new pool (the person answering)', 'everyone', a.length, a.map((x) => x.wouldUse), WOULD_USE),
      q('pool', 'How often each person would use it', 'people in all households', people.length, people.map((p) => p.pool), [...POOL_FREQUENCY, POOL_NONE], 'people'),
      q('purposes', 'What they would use it for', 'households where someone would use it', usingHouseholds.length, usingHouseholds.flatMap((x) => x.purposes), PURPOSES),
      q('imd', 'Deprivation of the area they live in (IMD 2025 decile)', 'everyone', a.length, a.map((x) => decileLabel(x.imdDecile)), [...DECILES, 'Not known']),
      q('swim', 'How often each person swims now', 'people in households that swim', swimPeople.length, swimPeople.map((p) => p.swim!), [...SWIM_FREQUENCY, SWIM_NONE], 'people'),
      q('swimPlaces', 'Where they swim now', 'everyone', a.length, a.flatMap((x) => x.swimPlaces), SWIM_PLACES),
      q('travelDistance', 'How far they travel to swim', 'households that swim', swimmingHouseholds.length, swimmingHouseholds.map((x) => x.travelDistance!), TRAVEL_DISTANCE),
      q('visit', 'How often each person visits Meadowbrook', 'people in households that visit', visitPeople.length, visitPeople.map((p) => p.visit!), [...VISIT_FREQUENCY, VISIT_NONE], 'people'),
      q('facilities', 'What they use at Meadowbrook', 'households that visit', visitorHouseholds.length, visitorHouseholds.flatMap((x) => x.facilities), FACILITIES),
      q('ageGroup', 'Age group (the person answering)', 'everyone', a.length, a.map((x) => x.ageGroup), AGE_GROUPS),
      q('source', 'Where the link came from', 'everyone', a.length, a.map((x) => x.source ?? '(direct)'), []),
    ],
    others,
    comments: rs.filter((r) => r.answers.comments)
      .map((r) => ({ at: new Date(r.submittedAt), sector: r.answers.postcodeSector, text: r.answers.comments! }))
      .reverse(),
    olderVersion: all.length - current.length,
  };
}
