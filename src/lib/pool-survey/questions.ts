// The pool community survey: one place for the questions and their options.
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
// Spec: spec/pool-survey/01-pool-survey.md

/** Shown in the sheet against each response. Bump when wording or options change. */
export const SURVEY_VERSION = 'v1';

/**
 * After this instant the page shows a "survey closed" message and the API
 * refuses new responses. null = open. ISO string, e.g. '2026-03-31T23:59:59Z'.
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

export const CHILD_BANDS = [
  { key: 'under5', label: 'Under 5' },
  { key: 'age5to8', label: '5–8' },
  { key: 'age9to12', label: '9–12' },
  { key: 'age13to17', label: '13–17' },
] as const;
export type ChildBand = (typeof CHILD_BANDS)[number]['key'];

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

export const DONT_SWIM = "I don't currently swim";
export const SWIM_PLACES = [
  DONT_SWIM,
  'Local indoor swimming pool',
  'Outdoor swimming pool or lido',
  'River',
  'Sea',
  'Swimming pools while on holiday',
] as const;
/** Ticking either of these asks which pool. */
export const NAMED_POOLS = ['Local indoor swimming pool', 'Outdoor swimming pool or lido'] as const;

export const SWIM_FREQUENCY = [
  'More than twice a week', 'Twice a week', 'Once a week', '2–3 times a month', 'Once a month', 'Less often',
] as const;

export const TRAVEL_DISTANCE = [
  'Less than 2 miles', '2–5 miles', '6–10 miles', '11–15 miles', 'More than 15 miles',
] as const;

/** Balanced: two yes, one middle, two no. */
export const WOULD_USE = [
  'Yes, definitely', 'Yes, probably', 'Possibly', 'Probably not', 'Definitely not',
] as const;

// "Me" rather than "Just me": someone on their own ticks only this, which is
// "just me", and someone with children can tick both, which tells us whether
// the adult would swim too or only take the children.
export const ME = 'Me';
export const NO_ONE = 'No one in my household';
export const HOUSEHOLD_USERS = [
  ME,
  'Partner',
  'Children under 5',
  'Children aged 5–8',
  'Children aged 9–12',
  'Children aged 13–17',
  'Other adult family members',
  NO_ONE,
] as const;
/** Options that cannot be combined with any other. */
export const HOUSEHOLD_EXCLUSIVE = [NO_ONE] as const;

export const HOUSEHOLD_FREQUENCY = [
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

export const NOTHING_STOPS = "Nothing, we'd definitely use it";
export const BARRIERS = [
  'Price',
  'Opening times',
  'Only being open part of the year',
  'Getting there or parking',
  'Changing facilities',
  'Accessibility',
  'Not confident in the water',
  NOTHING_STOPS,
] as const;

/** Weekly or more: the household frequencies that count as a likely regular. */
export const WEEKLY_OR_MORE = ['More than twice a week', 'Twice a week', 'Once a week'] as const;

export const MAX_TEXT = 1000;
export const MAX_SHORT = 120;
