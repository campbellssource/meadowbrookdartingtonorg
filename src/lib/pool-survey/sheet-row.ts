// One response as sheet rows: one row on "Responses", and one row per person in
// the household on "People".
//
// "People" is there so the group can count individuals, not households, at each
// frequency ("how many people would swim weekly?") with a pivot table, which is
// what funders ask for. The area columns are repeated on it so people can be
// counted by area too without a lookup.
//
// Column order is pinned by a test. Add columns at the end only: the group will
// build pivot tables and charts on these tabs, and those refer to columns by
// letter.

import { isWeeklyOrMore, POOL_NONE, VISIT_NONE } from './questions.ts';
import type { SurveyAnswers } from './validate.ts';

export const TAB = 'Responses';
export const PEOPLE_TAB = 'People';

export const HEADERS = [
  'Response ID',
  'Submitted',
  'Postcode sector',
  'Postcode district',
  'LSOA code',
  'LSOA name',
  'Deprivation decile (IMD 2025, 1 = most deprived)',
  'Age group',
  'People in household',
  'Adults',
  'Children under 5',
  'Children 5–8',
  'Children 9–12',
  'Children 13–17',
  'Anyone visits Meadowbrook',
  'People visiting weekly or more',
  'People visiting at all',
  'Facilities used',
  'Facilities (other)',
  'Swims now at',
  'Swims (other)',
  'Travels to swim',
  'Would use new pool',
  "People who'd use it weekly or more",
  "People who'd use it at all",
  'Would use it for',
  'Use (other)',
  'Anything else',
  'Likely regular household',
  'Source',
  'Survey version',
] as const;

export const PEOPLE_HEADERS = [
  'Response ID',
  'Submitted',
  'Person',
  'Age band',
  'Visits Meadowbrook',
  'Swims now',
  'Would use new pool',
  'Postcode sector',
  'LSOA code',
  'Deprivation decile',
] as const;

export const LAST_COLUMN = columnLetter(HEADERS.length);
export const PEOPLE_LAST_COLUMN = columnLetter(PEOPLE_HEADERS.length);

export function columnLetter(n: number): string {
  let s = '';
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

/**
 * Free text goes in as text, never as a formula. Rows are written USER_ENTERED
 * (so dates and numbers become real dates and numbers), and USER_ENTERED runs
 * anything starting with "=" -- a comment of "=IMPORTXML(...)" would otherwise
 * execute in the group's sheet. The leading apostrophe is Sheets' own "this is
 * text" marker and does not show in the cell.
 */
export const text = (v: string | null | undefined): string => (v ? `'${v}` : '');

const list = (v: string[]): string => v.join('; ');
const yn = (v: boolean): string => (v ? 'Yes' : 'No');

/** "2026-12-10 17:42" in London time, which USER_ENTERED reads as a date-time. */
export function londonStamp(d: Date): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export function responseRow(id: string, submittedAt: Date, a: SurveyAnswers): string[] {
  const h = a.household;
  const visiting = a.people.filter((p) => p.visit && p.visit !== VISIT_NONE);
  const using = a.people.filter((p) => p.pool !== POOL_NONE);
  return [
    id,
    londonStamp(submittedAt),
    a.postcodeSector,
    a.postcodeDistrict,
    a.lsoaCode ?? '',
    a.lsoaName ?? '',
    a.imdDecile === null ? '' : String(a.imdDecile),
    a.ageGroup,
    String(a.people.length),
    String(h.adults),
    String(h.under5),
    String(h.age5to8),
    String(h.age9to12),
    String(h.age13to17),
    yn(a.visitsMeadowbrook),
    String(visiting.filter((p) => isWeeklyOrMore(p.visit)).length),
    String(visiting.length),
    list(a.facilities),
    text(a.facilitiesOther),
    list(a.swimPlaces),
    text(a.swimPlacesOther),
    a.travelDistance ?? '',
    a.wouldUse,
    String(using.filter((p) => isWeeklyOrMore(p.pool)).length),
    String(using.length),
    list(a.purposes),
    text(a.purposesOther),
    text(a.comments),
    yn(a.likelyRegular),
    a.source ?? '',
    a.surveyVersion,
  ];
}

export function peopleRows(id: string, submittedAt: Date, a: SurveyAnswers): string[][] {
  const at = londonStamp(submittedAt);
  return a.people.map((p) => [
    id,
    at,
    p.label,
    p.band === 'adults' ? 'Adult' : p.band === 'under5' ? 'Under 5' : p.band === 'age5to8' ? '5–8' : p.band === 'age9to12' ? '9–12' : '13–17',
    p.visit ?? VISIT_NONE,
    p.swim ?? "Doesn't swim",
    p.pool,
    a.postcodeSector,
    a.lsoaCode ?? '',
    a.imdDecile === null ? '' : String(a.imdDecile),
  ]);
}
