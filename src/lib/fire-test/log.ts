// The fire alarm test log: what a test record is, how it is checked, and how it
// is written as a row. Pure -- no network, no Firestore, no Keystatic -- so every
// rule here is tested without mocks. See spec/fire-alarm-test/README.md.
//
// The row layout is the logbook. Fire-safety logbook guidance wants date and time,
// who tested, which call point, pass or fail, and notes on faults, each readable
// on its own. Columns are only ever appended to the right, never reordered: the
// Summary tab's formulas refer to them by letter.

import { LONDON } from '../booking/time.ts';

export interface CallPoint { no: string; location: string; area: string }

export const ORGANISATIONS = ['DRA', 'Things Happen Here', 'Pizza Logica', 'Other'] as const;
export type Organisation = typeof ORGANISATIONS[number];

export type SignInMethod = 'google' | 'email-link';

/** The Yes/No checks, in the order the form asks them. */
export const CHECKS = [
  { key: 'callPointOk', label: 'Call point clearly marked, unobstructed and undamaged?' },
  { key: 'alarmSounded', label: 'Did the alarm go off?' },
] as const;
export type CheckKey = typeof CHECKS[number]['key'];

export interface FireTest {
  id: string;
  /** Server time. Never taken from the client. */
  at: Date;
  /** From the session. Never taken from the form. */
  email: string;
  via: SignInMethod;
  name: string;
  organisation: string;
  callPointNo: string;
  callPointLocation: string;
  checks: Record<CheckKey, boolean>;
  faults: string;
  actionTaken: string;
  outcome: 'Pass' | 'Fail';
  /** Any check answered No, including a damaged call point on an otherwise good test. */
  fault: boolean;
}

export const RESPONSE_HEADERS = [
  'Timestamp', 'Name', 'Email', 'Organisation', 'Sign-in method',
  'Call point no.', 'Call point location', 'Outcome',
  'Call point OK', 'Alarm went off',
  'Faults', 'Action taken', 'Test ID',
] as const;
/** The Test ID column, used to make a retried append idempotent. */
export const ID_COLUMN = 'M';
export const LAST_COLUMN = 'M';

const MAX_TEXT = 1000;
const clean = (v: unknown, max = 200): string =>
  String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);

const yesNo = (v: unknown): boolean | null => {
  const s = String(v ?? '').toLowerCase();
  if (s === 'yes' || s === 'true') return true;
  if (s === 'no' || s === 'false') return false;
  return null;
};

/**
 * Pass if the alarm went off. The call point's condition is deliberately not part
 * of it: a damaged call point with a good test is a Pass with a note (and still
 * emails H&S).
 */
export function outcomeOf(checks: Record<CheckKey, boolean>): 'Pass' | 'Fail' {
  return checks.alarmSounded ? 'Pass' : 'Fail';
}

export type Validated =
  | { ok: true; test: Omit<FireTest, 'id' | 'at' | 'email' | 'via'> }
  | { ok: false; errors: Record<string, string> };

/** Checks a submitted form. Identity and time are not in it and are not read from it. */
export function validateForm(body: Record<string, unknown>, callPoints: CallPoint[]): Validated {
  const errors: Record<string, string> = {};

  const name = clean(body.name, 120);
  if (!name) errors.name = 'Please give your name.';

  const orgChoice = clean(body.organisation, 60);
  let organisation = orgChoice;
  if (!(ORGANISATIONS as readonly string[]).includes(orgChoice)) {
    errors.organisation = 'Please say who you are testing on behalf of.';
  } else if (orgChoice === 'Other') {
    const other = clean(body.organisationOther, 80);
    if (!other) errors.organisation = 'Please say which organisation.';
    organisation = `Other: ${other}`;
  }

  const cp = callPoints.find((c) => c.no === clean(body.callPoint, 10));
  if (!cp) errors.callPoint = 'Please choose the call point you tested.';

  const checks = {} as Record<CheckKey, boolean>;
  for (const { key } of CHECKS) {
    const v = yesNo(body[key]);
    if (v === null) errors[key] = 'Please answer Yes or No.';
    else checks[key] = v;
  }

  const faults = clean(body.faults, MAX_TEXT);
  const actionTaken = clean(body.actionTaken, MAX_TEXT);
  const anyNo = CHECKS.some(({ key }) => checks[key] === false);
  if (anyNo && !faults) errors.faults = 'You answered No above, so please describe what happened.';

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    test: {
      name, organisation,
      callPointNo: cp!.no, callPointLocation: cp!.location,
      checks, faults, actionTaken,
      outcome: outcomeOf(checks),
      fault: anyNo,
    },
  };
}

/** `2026-12-18 10:02`, Europe/London. Written USER_ENTERED, so the sheet reads it as a date-time. */
export function londonStamp(d: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: LONDON, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** Readable date for the page and emails: "Fri 18 Dec 2026, 10:02". */
export function londonReadable(d: Date): string {
  return d.toLocaleString('en-GB', {
    timeZone: LONDON, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
}

const yn = (b: boolean): string => (b ? 'Yes' : 'No');

/**
 * One row of `Responses`. Free text is prefixed with an apostrophe when it starts
 * with a formula character, so a tester typing "=HYPERLINK(…)" gets text, not a
 * formula, under USER_ENTERED.
 */
export function rowFor(t: FireTest): string[] {
  const text = (s: string): string => (/^[=+\-@]/.test(s) ? `'${s}` : s);
  return [
    londonStamp(t.at), text(t.name), t.email, text(t.organisation),
    t.via === 'google' ? 'Google' : 'Email link',
    t.callPointNo, text(t.callPointLocation), t.outcome,
    yn(t.checks.callPointOk), yn(t.checks.alarmSounded),
    text(t.faults), text(t.actionTaken), t.id,
  ];
}

/** The minimum a past test needs for "next due" and "last 5". */
export interface PastTest {
  at: Date;
  callPointNo: string;
  callPointLocation: string;
  outcome: 'Pass' | 'Fail';
  organisation: string;
  name: string;
}

/**
 * The call point tested longest ago, so all are covered in rotation (BS 5839-1).
 * Never tested beats anything; ties go to the order the call points are listed in.
 */
export function nextDue(
  callPoints: CallPoint[], history: Pick<PastTest, 'at' | 'callPointNo'>[],
): CallPoint | null {
  if (callPoints.length === 0) return null;
  const last = new Map<string, number>();
  for (const h of history) {
    const t = h.at.getTime();
    if (t > (last.get(h.callPointNo) ?? -Infinity)) last.set(h.callPointNo, t);
  }
  let best = callPoints[0];
  let bestAt = last.get(best.no) ?? -Infinity;
  for (const cp of callPoints.slice(1)) {
    const at = last.get(cp.no) ?? -Infinity;
    if (at < bestAt) { best = cp; bestAt = at; }
  }
  return best;
}

export interface RecentRow {
  when: string;
  callPoint: string;
  outcome: 'Pass' | 'Fail';
  organisation: string;
  /** Only for Workspace viewers. Absent, not blank, for everyone else. */
  name?: string;
}

/**
 * The last five tests, newest first. External testers see the organisation but
 * not who: this is the only view of the log they ever get.
 */
export function recentFor(history: PastTest[], viewerIsWorkspace: boolean, n = 5): RecentRow[] {
  return [...history]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, n)
    .map((h) => ({
      when: londonReadable(h.at),
      callPoint: `${h.callPointNo} – ${h.callPointLocation}`,
      outcome: h.outcome,
      organisation: h.organisation,
      ...(viewerIsWorkspace ? { name: h.name } : {}),
    }));
}

export const DAY_MS = 86_400_000;
export const OVERDUE_REPEAT_DAYS = 7;

/**
 * Whether the daily job should send the overdue email now.
 *
 * Overdue once nothing has been logged for `overdueDays` since the later of the
 * last test and when the check started watching (so launch day is not "overdue
 * since forever"). Sent once, then every 7 days until a test is logged; a test
 * after the last email resets it.
 */
export function overdueDecision(input: {
  now: Date;
  lastTestAt: Date | null;
  watchingSince: Date;
  lastEmailAt: Date | null;
  overdueDays: number;
}): { send: boolean; daysSince: number } {
  const { now, lastTestAt, watchingSince, lastEmailAt, overdueDays } = input;
  const since = lastTestAt && lastTestAt > watchingSince ? lastTestAt : watchingSince;
  const daysSince = Math.floor((now.getTime() - since.getTime()) / DAY_MS);
  if (now.getTime() - since.getTime() < overdueDays * DAY_MS) return { send: false, daysSince };
  // An email sent before the last test belongs to a gap that has since closed.
  if (lastEmailAt && lastEmailAt > since
      && now.getTime() - lastEmailAt.getTime() < OVERDUE_REPEAT_DAYS * DAY_MS) {
    return { send: false, daysSince };
  }
  return { send: true, daysSince };
}

/**
 * The written steps with `{code}` filled in. The code is only ever passed in at
 * render time from the sheet; Keystatic holds the placeholder, never the code.
 */
export function fillCode(text: string, code: string | null): string {
  return text.replaceAll('{code}', code ?? '(code unavailable — ask the H&S team)');
}

// --- Rota -----------------------------------------------------------------
//
// The Rota tab says who looks after which call points. The daily job (20:00)
// reminds them on the Thursday before the Friday their call point is due, so
// a business only tests in the weeks its own call points come round.

/** One person on the Rota tab. `callPoints` is 'all' for "All" (or blank). */
export interface RotaEntry {
  name: string;
  email: string;
  organisation: string;
  callPoints: string[] | 'all';
  active: boolean;
}

/** Everyone active on the rota for this call point, each address once. */
export function rotaFor(entries: RotaEntry[], callPointNo: string): RotaEntry[] {
  const seen = new Set<string>();
  return entries.filter((e) => e.active
    && (e.callPoints === 'all' || e.callPoints.includes(callPointNo))
    && !seen.has(e.email) && (seen.add(e.email), true));
}

/** `2026-12-18` and `Thu`, as London sees `d`. */
export function londonDay(d: Date): { key: string; weekday: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: LONDON, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return { key: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday };
}

/** Readable date only: "Fri 18 Dec". */
export function londonShortDay(d: Date): string {
  return d.toLocaleDateString('en-GB', { timeZone: LONDON, weekday: 'short', day: 'numeric', month: 'short' });
}

/** A test this recent counts as this week's, so no reminder is needed. */
export const ROTA_SKIP_IF_TESTED_WITHIN_DAYS = 6;

/**
 * Whether tonight's run sends the rota reminder: only on a Thursday (London),
 * for tomorrow's Friday test, and not if someone has already tested this week.
 * `fridayKey` names the week, so each Friday is reminded about at most once.
 */
export function rotaReminderDecision(now: Date, lastTestAt: Date | null): {
  send: boolean; reason: 'not-thursday' | 'tested-this-week' | 'due'; friday: Date; fridayKey: string;
} {
  const friday = new Date(now.getTime() + DAY_MS);
  const fridayKey = londonDay(friday).key;
  if (londonDay(now).weekday !== 'Thu') return { send: false, reason: 'not-thursday', friday, fridayKey };
  if (lastTestAt && now.getTime() - lastTestAt.getTime() < ROTA_SKIP_IF_TESTED_WITHIN_DAYS * DAY_MS) {
    return { send: false, reason: 'tested-this-week', friday, fridayKey };
  }
  return { send: true, reason: 'due', friday, fridayKey };
}
