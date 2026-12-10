// One response as one row of the working group's sheet.
//
// Column order is pinned by a test. Add columns at the end only: the group will
// build pivot tables and charts on this tab, and those refer to columns by
// letter.

import type { SurveyAnswers } from './validate.ts';

export const TAB = 'Responses';

export const HEADERS = [
  'Response ID',
  'Submitted',
  'Postcode sector',
  'Postcode district',
  'Age group',
  'Children in household',
  'Children under 5',
  'Children 5–8',
  'Children 9–12',
  'Children 13–17',
  'Visits Meadowbrook',
  'Visit frequency',
  'Facilities used',
  'Facilities (other)',
  'Swims now at',
  'Pools named',
  'Swims (other)',
  'Swim frequency',
  'Travels to swim',
  'Would use new pool',
  'Household users',
  'Household frequency',
  'Would use it for',
  'Use (other)',
  'What might stop them',
  'Barriers (other)',
  'Anything else',
  'Likely regular',
  'Source',
  'Survey version',
] as const;

export const LAST_COLUMN = columnLetter(HEADERS.length);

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
const n = (v: number | undefined): string => (v === undefined ? '' : String(v));

/** "2026-12-10 17:42" in London time, which USER_ENTERED reads as a date-time. */
export function londonStamp(d: Date): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export function responseRow(id: string, submittedAt: Date, a: SurveyAnswers): string[] {
  return [
    id,
    londonStamp(submittedAt),
    a.postcodeSector,
    a.postcodeDistrict,
    a.ageGroup,
    yn(a.hasChildren),
    n(a.children?.under5),
    n(a.children?.age5to8),
    n(a.children?.age9to12),
    n(a.children?.age13to17),
    yn(a.visitsMeadowbrook),
    a.visitFrequency ?? '',
    list(a.facilities),
    text(a.facilitiesOther),
    list(a.swimPlaces),
    text(a.poolNames),
    text(a.swimPlacesOther),
    a.swimFrequency ?? '',
    a.travelDistance ?? '',
    a.wouldUse,
    list(a.household),
    a.householdFrequency ?? '',
    list(a.purposes),
    text(a.purposesOther),
    list(a.barriers),
    text(a.barriersOther),
    text(a.comments),
    yn(a.likelyRegular),
    a.source ?? '',
    a.surveyVersion,
  ];
}
