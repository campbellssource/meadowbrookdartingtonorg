// Turning a submitted survey into a clean response, or a list of errors.
//
// Pure, so it can be tested without a server. The page applies the same skip
// logic in the browser, but the server does not trust it: an answer to a
// question that should have been skipped is dropped here, not stored. Otherwise
// someone who answered "yes", filled in the follow-ups, then went back and
// changed to "no" would leave answers in the sheet that contradict themselves.
//
// The full postcode is returned beside the answers, never inside them: the API
// uses it once to find the area (lib/pool-survey/area.ts) and then drops it.

import {
  AGE_GROUPS, HOUSEHOLD_BANDS, MAX_PER_BAND, roster, VISIT_NONE, VISIT_FREQUENCY, FACILITIES,
  SWIM_PLACES, NONE_SWIM, SOMEWHERE_ELSE, SWIM_NONE, SWIM_FREQUENCY, TRAVEL_DISTANCE, WOULD_USE,
  POOL_NONE, POOL_FREQUENCY, PURPOSES, isWeeklyOrMore, MAX_TEXT, MAX_SHORT, SURVEY_VERSION,
} from './questions.ts';
import type { Band, Household } from './questions.ts';

export interface Person {
  key: string;
  label: string;
  band: Band;
  /** Meadowbrook visits; null if nobody in the household visits. */
  visit: string | null;
  /** Swimming now; null if nobody in the household swims. */
  swim: string | null;
  /** A pool at Meadowbrook. */
  pool: string;
}

export interface SurveyAnswers {
  postcodeSector: string;          // "TQ9 6"
  postcodeDistrict: string;        // "TQ9"
  /** Filled in by the API from the full postcode; null if the lookup failed. */
  lsoaCode: string | null;
  lsoaName: string | null;
  /** IMD 2025 decile of the LSOA: 1 = most deprived 10% of England. */
  imdDecile: number | null;
  ageGroup: string;
  household: Household;
  people: Person[];
  visitsMeadowbrook: boolean;
  facilities: string[];
  facilitiesOther: string | null;
  swimPlaces: string[];
  swimPlacesOther: string | null;
  travelDistance: string | null;
  wouldUse: string;
  purposes: string[];
  purposesOther: string | null;
  comments: string | null;
  /** Where the link came from, e.g. ?src=ptfa. Lets the group see which channels work. */
  source: string | null;
  /** Derived: definitely/probably yes, and someone in the household would go weekly or more. */
  likelyRegular: boolean;
  surveyVersion: string;
}

export type Validation =
  | { ok: true; answers: SurveyAnswers; fullPostcode: string }
  | { ok: false; errors: Record<string, string> }
  | { ok: false; bot: true };

/** Anything quicker than this is not a person reading the questions. */
export const MIN_SECONDS = 4;

/** "tq9 6ej" -> { full: "TQ9 6EJ", district: "TQ9", sector: "TQ9 6" }. A full UK postcode only. */
export function parsePostcode(raw: unknown): { full: string; district: string; sector: string } | null {
  if (typeof raw !== 'string') return null;
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const m = /^([A-Z]{1,2}[0-9][A-Z0-9]?)([0-9])([A-Z]{2})$/.exec(s);
  if (!m) return null;
  return { full: `${m[1]} ${m[2]}${m[3]}`, district: m[1], sector: `${m[1]} ${m[2]}` };
}

/** Trimmed, control characters removed, capped. Empty -> null. */
export function cleanText(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const t = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
  return t || null;
}

const one = (raw: unknown, allowed: readonly string[]): string | null =>
  typeof raw === 'string' && allowed.includes(raw) ? raw : null;

/** Only known options, each once, in the order the form shows them. */
const many = (raw: unknown, allowed: readonly string[]): string[] => {
  const given = new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : []);
  return allowed.filter((a) => given.has(a));
};

const yesNo = (raw: unknown): boolean | null => (raw === 'Yes' ? true : raw === 'No' ? false : null);

function count(raw: unknown, min: number): number {
  if (raw === '' || raw === undefined || raw === null) return min;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(n) && n >= min && n <= MAX_PER_BAND ? n : min;
}

export function validate(body: Record<string, unknown>, now = Date.now()): Validation {
  // Bots: a filled honeypot, or a whole survey in under a few seconds. Told it
  // worked, so they have no signal to adapt to.
  if (typeof body.website === 'string' && body.website.trim() !== '') return { ok: false, bot: true };
  const started = Number(body.startedAt);
  if (Number.isFinite(started) && started > 0 && now - started < MIN_SECONDS * 1000) return { ok: false, bot: true };

  const errors: Record<string, string> = {};

  const pc = parsePostcode(body.postcode);
  if (!pc) errors.postcode = 'Please enter your full postcode, like TQ9 6EJ.';

  const ageGroup = one(body.ageGroup, AGE_GROUPS);
  if (!ageGroup) errors.ageGroup = 'Please choose an age group.';

  const givenHousehold = (body.household ?? {}) as Record<string, unknown>;
  const household = Object.fromEntries(HOUSEHOLD_BANDS.map(({ key }) =>
    [key, count(givenHousehold[key], key === 'adults' ? 1 : 0)])) as Household;
  const people = roster(household);
  const givenPeople = (body.people ?? {}) as Record<string, Record<string, unknown>>;
  const answerFor = (key: string, q: string) => (givenPeople[key] ?? {})[q];

  // Meadowbrook
  const visits = yesNo(body.visitsMeadowbrook);
  if (visits === null) errors.visitsMeadowbrook = 'Please say whether anyone in your household visits Meadowbrook.';
  const visitOptions = [VISIT_NONE, ...VISIT_FREQUENCY];
  const visitAnswers = people.map((p) => (visits ? one(answerFor(p.key, 'visit'), visitOptions) : null));
  if (visits && visitAnswers.some((v) => v === null)) errors.visit = 'Please say how often each person visits.';
  const anyoneVisits = visits === true && visitAnswers.some((v) => v && v !== VISIT_NONE);
  const facilities = anyoneVisits ? many(body.facilities, FACILITIES) : [];
  const facilitiesOther = anyoneVisits ? cleanText(body.facilitiesOther, MAX_SHORT) : null;

  // Swimming now. "None of us swim" plus a place is a contradiction; the place
  // wins, being the more specific answer (the form does not allow both).
  let swimPlaces = many(body.swimPlaces, SWIM_PLACES);
  if (swimPlaces.includes(NONE_SWIM) && swimPlaces.length > 1) swimPlaces = swimPlaces.filter((p) => p !== NONE_SWIM);
  if (swimPlaces.length === 0) errors.swimPlaces = "Please tick where you swim now, or that none of you do.";
  const swims = swimPlaces.length > 0 && !swimPlaces.includes(NONE_SWIM);
  const swimPlacesOther = swimPlaces.includes(SOMEWHERE_ELSE) ? cleanText(body.swimPlacesOther, MAX_SHORT) : null;
  const swimOptions = [SWIM_NONE, ...SWIM_FREQUENCY];
  const swimAnswers = people.map((p) => (swims ? one(answerFor(p.key, 'swim'), swimOptions) : null));
  if (swims && swimAnswers.some((v) => v === null)) errors.swim = 'Please say how often each person swims.';
  const travelDistance = swims ? one(body.travelDistance, TRAVEL_DISTANCE) : null;
  if (swims && !travelDistance) errors.travelDistance = 'Please say roughly how far you travel to swim.';

  // A new pool
  const wouldUse = one(body.wouldUse, WOULD_USE);
  if (!wouldUse) errors.wouldUse = 'Please say whether you would use a new pool.';
  const poolOptions = [POOL_NONE, ...POOL_FREQUENCY];
  const poolAnswers = people.map((p) => one(answerFor(p.key, 'pool'), poolOptions));
  if (poolAnswers.some((v) => v === null)) errors.pool = 'Please say how often each person would use it.';
  const anyoneWould = poolAnswers.some((v) => v && v !== POOL_NONE);
  const purposes = anyoneWould ? many(body.purposes, PURPOSES) : [];
  const purposesOther = anyoneWould ? cleanText(body.purposesOther, MAX_SHORT) : null;

  const comments = cleanText(body.comments, MAX_TEXT);
  const source = cleanText(body.source, 40)?.toLowerCase().replace(/[^a-z0-9_-]/g, '') || null;

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const personRows: Person[] = people.map((p, i) => ({
    key: p.key, label: p.label, band: p.band,
    visit: visitAnswers[i], swim: swimAnswers[i], pool: poolAnswers[i]!,
  }));
  const likelyRegular = (wouldUse === 'Yes, definitely' || wouldUse === 'Yes, probably')
    && personRows.some((p) => isWeeklyOrMore(p.pool));

  return {
    ok: true,
    fullPostcode: pc!.full,
    answers: {
      postcodeSector: pc!.sector, postcodeDistrict: pc!.district,
      lsoaCode: null, lsoaName: null, imdDecile: null,
      ageGroup: ageGroup!, household, people: personRows,
      visitsMeadowbrook: anyoneVisits, facilities, facilitiesOther,
      swimPlaces, swimPlacesOther, travelDistance,
      wouldUse: wouldUse!, purposes, purposesOther,
      comments, source, likelyRegular, surveyVersion: SURVEY_VERSION,
    },
  };
}
