// Turning a submitted survey into a clean response, or a list of errors.
//
// Pure, so it can be tested without a server. The page applies the same skip
// logic in the browser, but the server does not trust it: an answer to a
// question that should have been skipped is dropped here, not stored. Otherwise
// someone who answered "yes", filled in the follow-ups, then went back and
// changed to "no" would leave answers in the sheet that contradict themselves.

import {
  AGE_GROUPS, CHILD_BANDS, VISIT_FREQUENCY, FACILITIES, SWIM_PLACES, DONT_SWIM, NAMED_POOLS,
  SWIM_FREQUENCY, TRAVEL_DISTANCE, WOULD_USE, HOUSEHOLD_USERS, HOUSEHOLD_EXCLUSIVE, NO_ONE,
  HOUSEHOLD_FREQUENCY, PURPOSES, BARRIERS, NOTHING_STOPS, WEEKLY_OR_MORE, MAX_TEXT, MAX_SHORT,
  SURVEY_VERSION,
} from './questions.ts';
import type { ChildBand } from './questions.ts';

export interface SurveyAnswers {
  postcodeSector: string;          // "TQ9 6"
  postcodeDistrict: string;        // "TQ9"
  ageGroup: string;
  hasChildren: boolean;
  children: Record<ChildBand, number> | null;
  visitsMeadowbrook: boolean;
  visitFrequency: string | null;
  facilities: string[];
  facilitiesOther: string | null;
  swimPlaces: string[];
  poolNames: string | null;
  swimPlacesOther: string | null;
  swimFrequency: string | null;
  travelDistance: string | null;
  wouldUse: string;
  household: string[];
  householdFrequency: string | null;
  purposes: string[];
  purposesOther: string | null;
  barriers: string[];
  barriersOther: string | null;
  comments: string | null;
  /** Where the link came from, e.g. ?src=ptfa. Lets the group see which channels work. */
  source: string | null;
  /** Derived: definitely/probably yes, and a household visiting weekly or more. */
  likelyRegular: boolean;
  surveyVersion: string;
}

export type Validation =
  | { ok: true; answers: SurveyAnswers }
  | { ok: false; errors: Record<string, string> }
  | { ok: false; bot: true };

/** Anything quicker than this is not a person reading fifteen questions. */
export const MIN_SECONDS = 4;

/** "tq9 6ej", "TQ96EJ", "TQ9 6" -> { district: "TQ9", sector: "TQ9 6" }. Never keeps the full postcode. */
export function postcodeSector(raw: unknown): { district: string; sector: string } | null {
  if (typeof raw !== 'string') return null;
  const s = raw.toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim().replace(/\s+/g, ' ');
  const outward = '([A-Z]{1,2}[0-9][A-Z0-9]?)';
  // With a space, the space says where the outward code ends.
  let m = new RegExp(`^${outward} ([0-9])(?:[A-Z]{0,2})$`).exec(s);
  // Without one, the inward code's digit is the first digit after a valid outward code.
  m ??= new RegExp(`^${outward}([0-9])(?:[A-Z]{2})?$`).exec(s.replace(/ /g, ''));
  if (!m) return null;
  return { district: m[1], sector: `${m[1]} ${m[2]}` };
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

function count(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : 0;
  return Number.isInteger(n) && n >= 0 && n <= 20 ? n : 0;
}

export function validate(body: Record<string, unknown>, now = Date.now()): Validation {
  // Bots: a filled honeypot, or a whole survey in under a few seconds. Told it
  // worked, so they have no signal to adapt to.
  if (typeof body.website === 'string' && body.website.trim() !== '') return { ok: false, bot: true };
  const started = Number(body.startedAt);
  if (Number.isFinite(started) && started > 0 && now - started < MIN_SECONDS * 1000) return { ok: false, bot: true };

  const errors: Record<string, string> = {};

  const pc = postcodeSector(body.postcode);
  if (!pc) errors.postcode = 'Please enter the first part of your postcode and the first number after the space, like TQ9 6.';

  const ageGroup = one(body.ageGroup, AGE_GROUPS);
  if (!ageGroup) errors.ageGroup = 'Please choose an age group.';

  const hasChildren = yesNo(body.hasChildren);
  if (hasChildren === null) errors.hasChildren = 'Please say whether there are children in your household.';
  let children: Record<ChildBand, number> | null = null;
  if (hasChildren) {
    const given = (body.children ?? {}) as Record<string, unknown>;
    children = Object.fromEntries(CHILD_BANDS.map(({ key }) => [key, count(given[key])])) as Record<ChildBand, number>;
  }

  const visits = yesNo(body.visitsMeadowbrook);
  if (visits === null) errors.visitsMeadowbrook = 'Please say whether you visit Meadowbrook.';
  const visitFrequency = visits ? one(body.visitFrequency, VISIT_FREQUENCY) : null;
  if (visits && !visitFrequency) errors.visitFrequency = 'Please say how often you visit.';
  const facilities = visits ? many(body.facilities, FACILITIES) : [];
  const facilitiesOther = visits ? cleanText(body.facilitiesOther, MAX_SHORT) : null;

  let swimPlaces = many(body.swimPlaces, SWIM_PLACES);
  const swimPlacesOther = cleanText(body.swimPlacesOther, MAX_SHORT);
  // "I don't swim" plus a place is a contradiction; the place wins, because it is
  // the more specific answer and the form would not have allowed both.
  if (swimPlaces.includes(DONT_SWIM) && (swimPlaces.length > 1 || swimPlacesOther)) {
    swimPlaces = swimPlaces.filter((p) => p !== DONT_SWIM);
  }
  if (swimPlaces.length === 0 && !swimPlacesOther) errors.swimPlaces = 'Please tick where you swim now, or that you don\'t.';
  const swims = swimPlaces.length > 0 ? !swimPlaces.includes(DONT_SWIM) : Boolean(swimPlacesOther);
  const poolNames = swimPlaces.some((p) => (NAMED_POOLS as readonly string[]).includes(p))
    ? cleanText(body.poolNames, MAX_SHORT) : null;
  const swimFrequency = swims ? one(body.swimFrequency, SWIM_FREQUENCY) : null;
  if (swims && !swimFrequency) errors.swimFrequency = 'Please say how often you swim.';
  const travelDistance = swims ? one(body.travelDistance, TRAVEL_DISTANCE) : null;
  if (swims && !travelDistance) errors.travelDistance = 'Please say roughly how far you travel to swim.';

  const wouldUse = one(body.wouldUse, WOULD_USE);
  if (!wouldUse) errors.wouldUse = 'Please say whether you would use a new pool.';

  let household = many(body.household, HOUSEHOLD_USERS);
  const exclusive = household.find((h) => (HOUSEHOLD_EXCLUSIVE as readonly string[]).includes(h));
  if (exclusive && household.length > 1) household = household.filter((h) => h !== exclusive);
  if (household.length === 0) errors.household = 'Please say who in your household would use the pool.';
  const anyoneWould = household.length > 0 && !household.includes(NO_ONE);
  const householdFrequency = anyoneWould ? one(body.householdFrequency, HOUSEHOLD_FREQUENCY) : null;
  if (anyoneWould && !householdFrequency) errors.householdFrequency = 'Please say how often your household would use it.';
  const purposes = anyoneWould ? many(body.purposes, PURPOSES) : [];
  const purposesOther = anyoneWould ? cleanText(body.purposesOther, MAX_SHORT) : null;

  let barriers = many(body.barriers, BARRIERS);
  const barriersOther = cleanText(body.barriersOther, MAX_SHORT);
  if (barriers.includes(NOTHING_STOPS) && (barriers.length > 1 || barriersOther)) {
    barriers = barriers.filter((b) => b !== NOTHING_STOPS);
  }

  const comments = cleanText(body.comments, MAX_TEXT);
  const source = cleanText(body.source, 40)?.toLowerCase().replace(/[^a-z0-9_-]/g, '') || null;

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const likelyRegular = (wouldUse === 'Yes, definitely' || wouldUse === 'Yes, probably')
    && (WEEKLY_OR_MORE as readonly string[]).includes(householdFrequency ?? '');

  return {
    ok: true,
    answers: {
      postcodeSector: pc!.sector, postcodeDistrict: pc!.district,
      ageGroup: ageGroup!, hasChildren: hasChildren!, children,
      visitsMeadowbrook: visits!, visitFrequency, facilities, facilitiesOther,
      swimPlaces, poolNames, swimPlacesOther, swimFrequency, travelDistance,
      wouldUse: wouldUse!, household, householdFrequency, purposes, purposesOther,
      barriers, barriersOther, comments, source, likelyRegular, surveyVersion: SURVEY_VERSION,
    },
  };
}
