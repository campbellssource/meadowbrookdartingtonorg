// Survey responses -> the numbers on /admin/pool-survey.
//
// Pure, so it is tested without a database. Mirrors the research plan's two
// questions: who Meadowbrook reaches now (visitors, by postcode sector), and who
// a pool would bring (would use it, and likely regulars).

import {
  AGE_GROUPS, VISIT_FREQUENCY, FACILITIES, SWIM_PLACES, SWIM_FREQUENCY, TRAVEL_DISTANCE, WOULD_USE,
  HOUSEHOLD_USERS, HOUSEHOLD_FREQUENCY, PURPOSES, BARRIERS,
} from './questions.ts';
import type { SurveyResponse } from './store.ts';

export interface SectorRow {
  sector: string;
  district: string;
  total: number;
  /** Visit Meadowbrook now: the existing catchment. */
  visitors: number;
  /** "Yes, definitely" or "Yes, probably". */
  wouldUse: number;
  /** Would use it, and the household weekly or more. */
  likelyRegular: number;
}

export interface Tally { label: string; count: number }

export interface Summary {
  total: number;
  visitors: number;
  wouldUse: number;
  likelyRegular: number;
  withChildren: number;
  children: number;
  nonSwimmers: number;
  firstAt: Date | null;
  lastAt: Date | null;
  sectors: SectorRow[];
  questions: { key: string; title: string; base: string; tallies: Tally[]; of: number }[];
  others: { question: string; text: string }[];
  comments: { at: Date; sector: string; text: string }[];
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

/** Counts in the order the survey offers them, plus anything not in that list (old wording) at the end. */
function tally(values: string[], order: readonly string[]): Tally[] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const known = order.map((label) => ({ label, count: counts.get(label) ?? 0 }));
  const extra = [...counts].filter(([l]) => !order.includes(l)).map(([label, count]) => ({ label, count }))
    .sort((x, y) => y.count - x.count);
  return [...known, ...extra];
}

const YES = ['Yes, definitely', 'Yes, probably'];

export function summarise(all: SurveyResponse[], range: Range = {}): Summary {
  const rs = all.filter((r) => inRange(r, range))
    .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());
  const a = rs.map((r) => r.answers);

  const bySector = new Map<string, SectorRow>();
  for (const x of a) {
    const row = bySector.get(x.postcodeSector)
      ?? { sector: x.postcodeSector, district: x.postcodeDistrict, total: 0, visitors: 0, wouldUse: 0, likelyRegular: 0 };
    row.total += 1;
    if (x.visitsMeadowbrook) row.visitors += 1;
    if (YES.includes(x.wouldUse)) row.wouldUse += 1;
    if (x.likelyRegular) row.likelyRegular += 1;
    bySector.set(x.postcodeSector, row);
  }

  const visitors = a.filter((x) => x.visitsMeadowbrook);
  const swimmers = a.filter((x) => x.swimFrequency !== null);
  const users = a.filter((x) => x.householdFrequency !== null);

  const q = (key: string, title: string, base: string, of: number, values: string[], order: readonly string[]) =>
    ({ key, title, base, of, tallies: tally(values, order) });

  const others: Summary['others'] = [];
  for (const x of a) {
    if (x.facilitiesOther) others.push({ question: 'Meadowbrook: other', text: x.facilitiesOther });
    if (x.poolNames) others.push({ question: 'Pools named', text: x.poolNames });
    if (x.swimPlacesOther) others.push({ question: 'Swims: other', text: x.swimPlacesOther });
    if (x.purposesOther) others.push({ question: 'Would use it for: other', text: x.purposesOther });
    if (x.barriersOther) others.push({ question: 'Barriers: other', text: x.barriersOther });
  }

  return {
    total: a.length,
    visitors: visitors.length,
    wouldUse: a.filter((x) => YES.includes(x.wouldUse)).length,
    likelyRegular: a.filter((x) => x.likelyRegular).length,
    withChildren: a.filter((x) => x.hasChildren).length,
    children: a.reduce((n, x) => n + (x.children ? Object.values(x.children).reduce((s, c) => s + c, 0) : 0), 0),
    nonSwimmers: a.filter((x) => x.swimPlaces.includes("I don't currently swim")).length,
    firstAt: rs[0]?.submittedAt ? new Date(rs[0].submittedAt) : null,
    lastAt: rs.at(-1)?.submittedAt ? new Date(rs.at(-1)!.submittedAt) : null,
    sectors: [...bySector.values()].sort((x, y) => y.total - x.total || x.sector.localeCompare(y.sector)),
    questions: [
      q('wouldUse', 'Would use a new pool', 'everyone', a.length, a.map((x) => x.wouldUse), WOULD_USE),
      q('householdFrequency', 'How often the household would go', 'households that would use it', users.length, users.map((x) => x.householdFrequency!), HOUSEHOLD_FREQUENCY),
      q('purposes', 'What they would use it for', 'households that would use it', users.length, users.flatMap((x) => x.purposes), PURPOSES),
      q('barriers', 'What might stop them', 'everyone', a.length, a.flatMap((x) => x.barriers), BARRIERS),
      q('household', 'Who in the household would use it', 'everyone', a.length, a.flatMap((x) => x.household), HOUSEHOLD_USERS),
      q('swimPlaces', 'Where they swim now', 'everyone', a.length, a.flatMap((x) => x.swimPlaces), SWIM_PLACES),
      q('swimFrequency', 'How often they swim', 'people who swim', swimmers.length, swimmers.map((x) => x.swimFrequency!), SWIM_FREQUENCY),
      q('travelDistance', 'How far they travel to swim', 'people who swim', swimmers.length, swimmers.map((x) => x.travelDistance!), TRAVEL_DISTANCE),
      q('visitFrequency', 'How often they visit Meadowbrook', 'Meadowbrook visitors', visitors.length, visitors.map((x) => x.visitFrequency!), VISIT_FREQUENCY),
      q('facilities', 'What they use at Meadowbrook', 'Meadowbrook visitors', visitors.length, visitors.flatMap((x) => x.facilities), FACILITIES),
      q('ageGroup', 'Age group', 'everyone', a.length, a.map((x) => x.ageGroup), AGE_GROUPS),
      q('source', 'Where the link came from', 'everyone', a.length, a.map((x) => x.source ?? '(direct)'), []),
    ],
    others,
    comments: rs.filter((r) => r.answers.comments)
      .map((r) => ({ at: new Date(r.submittedAt), sector: r.answers.postcodeSector, text: r.answers.comments! }))
      .reverse(),
  };
}
