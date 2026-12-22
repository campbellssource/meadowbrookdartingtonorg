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

// --- The test week ----------------------------------------------------------
//
// Tests are due on Fridays. One test in a Monday-to-Sunday week (London) covers
// that week's Friday. The Thursday reminder and the overdue email both use this
// one rule, so H&S is never told a test is late before anyone was asked to do it.

/** `2026-12-18` and `Thu`, as London sees `d`. */
export function londonDay(d: Date): { key: string; weekday: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: LONDON, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return { key: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday };
}

/** Noon UTC on a `yyyy-mm-dd` day: the same calendar day in London all year. */
export const dayDate = (key: string): Date => new Date(`${key}T12:00:00Z`);
const addDays = (key: string, n: number): string =>
  new Date(dayDate(key).getTime() + n * DAY_MS).toISOString().slice(0, 10);

/** The Friday of the Monday-to-Sunday week that `dayKey` falls in. */
export function fridayOfWeek(dayKey: string): string {
  const sinceMonday = (dayDate(dayKey).getUTCDay() + 6) % 7;
  return addDays(dayKey, 4 - sinceMonday);
}

/**
 * Whether the daily job should tell H&S that a Friday's test was missed.
 *
 * Looks at the latest Friday at least `alertDays` ago (2: Sunday evening's run).
 * Missed if nothing has been logged since the Monday of that week; a late test
 * settles it. Sent once per missed Friday, so an ongoing gap repeats weekly. A
 * failed send is retried by the next night's run. Fridays before the check
 * started watching do not count.
 */
export function overdueDecision(input: {
  now: Date;
  lastTestAt: Date | null;
  watchingSince: Date;
  lastEmailAt: Date | null;
  alertDays: number;
}): { send: boolean; friday: Date; daysOverdue: number } {
  const { now, lastTestAt, watchingSince, lastEmailAt, alertDays } = input;
  const today = londonDay(now).key;
  let friday = fridayOfWeek(today);
  // More than one step back when alertDays is long enough to reach past last Friday.
  while (friday > addDays(today, -alertDays)) friday = addDays(friday, -7);
  const daysOverdue = Math.round((dayDate(today).getTime() - dayDate(friday).getTime()) / DAY_MS);
  const no = { send: false, friday: dayDate(friday), daysOverdue };
  // yyyy-mm-dd strings compare in date order.
  if (lastTestAt && londonDay(lastTestAt).key >= addDays(friday, -4)) return no;
  if (londonDay(watchingSince).key > friday) return no;
  if (lastEmailAt && londonDay(lastEmailAt).key >= addDays(friday, alertDays)) return no;
  return { ...no, send: true };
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
// The Rota tab says which group looks after which call points and how to reach
// it. The daily job (20:00) steps through the call points, and on Thursday
// reminds the group whose call point is due on Friday.

/** One row of the Rota tab. `callPoints` is 'all' for "All" (or blank). */
export interface RotaEntry {
  name: string;
  /** 'chat' posts to the Facilities Chat space instead of emailing anyone. */
  channel: 'email' | 'chat';
  /** Empty for 'chat'. */
  email: string;
  organisation: string;
  callPoints: string[] | 'all';
  active: boolean;
}

/** Every active row for this call point, each address (and the Chat space) once. */
export function rotaFor(entries: RotaEntry[], callPointNo: string): RotaEntry[] {
  const seen = new Set<string>();
  return entries.filter((e) => {
    const key = e.channel === 'chat' ? 'chat' : e.email;
    if (!e.active || seen.has(key)) return false;
    if (e.callPoints !== 'all' && !e.callPoints.includes(callPointNo)) return false;
    seen.add(key);
    return true;
  });
}

/** Readable date only: "Fri 18 Dec". */
export function londonShortDay(d: Date): string {
  return d.toLocaleDateString('en-GB', { timeZone: LONDON, weekday: 'short', day: 'numeric', month: 'short' });
}

/**
 * Whether tonight's run sends the rota reminder: on Thursday (London), for
 * tomorrow's Friday test, and not if this week already has a test. Friday's run
 * is the second chance if Thursday's could not send (`late`). `fridayKey` names
 * the week: a Friday already reminded about is refused by `claimRotaReminder`,
 * so on a normal Friday nothing more goes out.
 */
export function rotaReminderDecision(now: Date, lastTestAt: Date | null): {
  send: boolean; reason: 'not-reminder-day' | 'tested-this-week' | 'due'; friday: Date; fridayKey: string; late: boolean;
} {
  const today = londonDay(now);
  const fridayKey = fridayOfWeek(today.key);
  const friday = dayDate(fridayKey);
  const late = today.weekday === 'Fri';
  if (today.weekday !== 'Thu' && !late) return { send: false, reason: 'not-reminder-day', friday, fridayKey, late };
  if (lastTestAt && fridayOfWeek(londonDay(lastTestAt).key) === fridayKey) {
    return { send: false, reason: 'tested-this-week', friday, fridayKey, late };
  }
  return { send: true, reason: 'due', friday, fridayKey, late };
}
