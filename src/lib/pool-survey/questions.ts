// The Meadowbrook community survey: one place for the questions and options.
//
// The page renders from this, the API validates against it, and the sheet's
// column headings come from it. So a change to an option is made here once, and
// cannot leave the form offering something the server then rejects.
//
// Answers are stored as the option *labels*, not codes. The people reading the
// responses are the pool working group in a Google Sheet; "2–3 times a month"
// is what they want to filter on. The flip side: rewording a label splits old
// and new answers into two values. If a label must change once responses are
// coming in, bump SURVEY_VERSION so the sheet shows which wording each row saw.
//
// v2 (Dec 2026, after the Totnes Town Council clerk's input): full postcode in,
// area and deprivation decile out; named pools; frequencies per person, not per
// household; no barriers question.
//
// Spec: spec/pool-survey/01-pool-survey.md

/** Shown in the sheet against each response. Bump when wording or options change. */
export const SURVEY_VERSION = 'v2';

/**
 * After this instant the page shows a "survey closed" message and the API
 * refuses new responses. null = open. ISO string, e.g. '2027-03-31T23:59:59Z'.
 *
 * The working group expects to keep it open through the Our Dartington spring
 * issue, with an earlier cut of the data for the lottery bid. A data cut needs no
 * code change -- filter the sheet by "Submitted" -- so only the final close does.
 */
export const CLOSES_AT: string | null = null;

export const isClosed = (now = new Date()): boolean =>
  CLOSES_AT !== null && now.getTime() > new Date(CLOSES_AT).getTime();

export const AGE_GROUPS = [
  'Under 18', '18–24', '25–34', '35–44', '45–54', '55–64', '65–74', '75+', 'Prefer not to say',
] as const;

// ---- Household ----

/** The bands the household question counts, in order. Adults include the respondent. */
export const HOUSEHOLD_BANDS = [
  { key: 'adults', label: 'Adults (18+), including you', short: 'Adult' },
  { key: 'under5', label: 'Children under 5', short: 'Child under 5' },
  { key: 'age5to8', label: 'Children 5–8', short: 'Child 5–8' },
  { key: 'age9to12', label: 'Children 9–12', short: 'Child 9–12' },
  { key: 'age13to17', label: 'Children 13–17', short: 'Child 13–17' },
] as const;
export type Band = (typeof HOUSEHOLD_BANDS)[number]['key'];
export type Household = Record<Band, number>;

/** Per band; and the whole household, so the per-person rows stay a few clicks. */
export const MAX_PER_BAND = 8;
export const MAX_PEOPLE = 12;

export interface RosterPerson { key: string; label: string; band: Band; bandLabel: string }

/**
 * The people the per-person questions ask about: "You", "Adult 2", "Child 5–8",
 * "Child 5–8 (2)"... Keys are stable for a given household, so answers survive
 * the household being changed after they were given.
 */
export function roster(h: Partial<Household>): RosterPerson[] {
  const out: RosterPerson[] = [];
  for (const b of HOUSEHOLD_BANDS) {
    const n = Math.min(MAX_PER_BAND, Math.max(b.key === 'adults' ? 1 : 0, Math.floor(Number(h[b.key]) || 0)));
    for (let i = 1; i <= n; i += 1) {
      if (out.length >= MAX_PEOPLE) return out;
      const label = b.key === 'adults' ? (i === 1 ? 'You' : `Adult ${i}`) : (n > 1 ? `${b.short} (${i})` : b.short);
      out.push({ key: `${b.key}-${i}`, label, band: b.key, bandLabel: b.key === 'adults' ? 'Adult' : b.short.replace('Child ', '') });
    }
  }
  return out;
}

// ---- Meadowbrook ----

export const VISIT_NONE = "Doesn't visit";
export const VISIT_FREQUENCY = [
  'Daily', 'Several times a week', 'Once a week', '2–3 times a month', 'Once a month', 'A few times a year',
] as const;

export const FACILITIES = [
  'Pizzalogica',
  'Things Happen Here',
  'Meadowbrook Community Building',
  'Somewhere Sauna',
  'Bike Track',
  'Nature areas',
  'Pavilions',
  'Football field',
  'MUGA (multi-use games area / tarmac area)',
  'Playground',
] as const;

// ---- Swimming now ----

export const NONE_SWIM = "None of us swim at the moment";
export const SOMEWHERE_ELSE = 'Another pool or somewhere else';
export const SWIM_PLACES = [
  NONE_SWIM,
  'Totnes Pavilions',
  'Kingsbridge Leisure Centre',
  'Dartmouth Leisure Centre',
  'Ivybridge Leisure Centre',
  'Torbay Leisure Centre',
  'Ashburton outdoor pool',
  'Bovey Tracey outdoor pool',
  'Buckfastleigh outdoor pool',
  'Dartmouth outdoor pool',
  'Salcombe outdoor pool',
  'Devon Hills',
  'River',
  'Sea',
  'Pools on holiday',
  SOMEWHERE_ELSE,
] as const;

export const SWIM_NONE = "Doesn't swim";
export const SWIM_FREQUENCY = [
  'More than twice a week', 'Twice a week', 'Once a week', '2–3 times a month', 'Once a month', 'Less often',
] as const;

export const TRAVEL_DISTANCE = [
  'Less than 2 miles', '2–5 miles', '6–10 miles', '11–15 miles', 'More than 15 miles',
] as const;

// ---- A new pool ----

/** Balanced: two yes, one middle, two no. */
export const WOULD_USE = [
  'Yes, definitely', 'Yes, probably', 'Possibly', 'Probably not', 'Definitely not',
] as const;

export const POOL_NONE = "Wouldn't use it";
export const POOL_FREQUENCY = [
  'More than twice a week', 'Twice a week', 'Once a week', '2–3 times a month', 'Once a month', 'A few times a year',
] as const;

export const PURPOSES = [
  'General fitness',
  'Lane swimming',
  'Family swimming and fun',
  "Children's swimming lessons",
  'Baby and toddler swimming',
  'Aquafit and water-based exercise',
  'Rehabilitation or low-impact exercise',
  'Social swimming',
] as const;

/** Weekly or more: the frequencies that count as regular. */
export const WEEKLY_OR_MORE = [
  'Daily', 'Several times a week', 'More than twice a week', 'Twice a week', 'Once a week',
] as const;
export const isWeeklyOrMore = (f: string | null | undefined): boolean =>
  !!f && (WEEKLY_OR_MORE as readonly string[]).includes(f);

export const MAX_TEXT = 1000;
export const MAX_SHORT = 120;
