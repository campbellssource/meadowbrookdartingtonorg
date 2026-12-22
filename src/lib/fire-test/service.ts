// What happens when a test is submitted, a link is asked for, or the daily job
// runs. Each takes its side effects as `deps`, so the rules (Firestore first,
// sheet failure is not a tester's problem, no enumeration) are tested without
// Google or Brevo. The API routes pass the real ones.

import { randomUUID } from 'node:crypto';
import type { Email } from '../booking/email.ts';
import { alertEmail } from '../booking/email.ts';

/** Subject tag on it@ alerts, so they are not filed as booking problems. */
const TAG = 'Fire alarm';
import type { Identity, Tester } from './auth.ts';
import { activeTester, issueLink, isWorkspaceEmail, REMINDER_LINK_MINUTES } from './auth.ts';
import type { CallPoint, FireTest, RotaEntry } from './log.ts';
import {
  londonShortDay, nextDue, overdueDecision, rotaFor, rotaReminderDecision, rowFor, validateForm,
} from './log.ts';
import type { FireSettings } from './sheet.ts';
import { DEFAULT_ALERT_EMAIL, DEFAULT_OVERDUE_ALERT_DAYS } from './sheet.ts';
import { FACILITIES_EMAIL, faultEmail, linkEmail, overdueEmail, rotaChatText, rotaReminderEmail } from './email.ts';

export interface SubmitDeps {
  saveTest(t: FireTest): Promise<void>;
  appendResponse(id: string, row: string[]): Promise<unknown>;
  markSheet(id: string, ok: boolean, error?: string | null): Promise<void>;
  send(e: Email): Promise<void>;
  now(): Date;
}

export type SubmitResult =
  | { ok: true; test: FireTest; emailedHs: boolean }
  | { ok: false; status: 400 | 500; errors?: Record<string, string>; error?: string };

export async function submitTest(
  deps: SubmitDeps, who: Identity, body: Record<string, unknown>,
  callPoints: CallPoint[], settings: Pick<FireSettings, 'alertEmail'>,
): Promise<SubmitResult> {
  const v = validateForm(body, callPoints);
  if (!v.ok) return { ok: false, status: 400, errors: v.errors };

  const test: FireTest = {
    ...v.test, id: randomUUID(), at: deps.now(), email: who.email, via: who.via,
  };

  // Firestore first. If this fails the tester must be told: nothing has been kept.
  try {
    await deps.saveTest(test);
  } catch (err) {
    console.error('fire-test: Firestore write failed', err);
    await safeSend(deps, alertEmail(' Fire alarm test NOT saved', [
      'A fire alarm test could not be saved to Firestore. The tester was asked to try again.',
      '', `Error: ${err instanceof Error ? err.message : String(err)}`,
    ], TAG));
    return { ok: false, status: 500, error: 'We could not save your test. Please try again in a minute, or email healthandsafety@meadowbrookdartington.org.' };
  }

  // The fault email before the sheet: H&S hearing about a fault must not wait on
  // (or be lost behind) the readable copy.
  let emailedHs = false;
  if (test.fault) {
    try {
      await deps.send(faultEmail(test, settings.alertEmail));
      emailedHs = true;
    } catch (err) {
      console.error('fire-test: fault email failed', err);
      await safeSend(deps, alertEmail(' Fire alarm fault email FAILED', [
        `The H&S fault email for test ${test.id} could not be sent. Please forward this to ${settings.alertEmail}.`,
        '', ...rowFor(test).map((c, i) => `${i + 1}. ${c}`),
      ], TAG));
    }
  }

  // The sheet is the readable copy. A failure here is it@'s problem, not the tester's:
  // the test is kept, and the daily job retries it.
  try {
    await deps.appendResponse(test.id, rowFor(test));
    await deps.markSheet(test.id, true).catch((e) => console.error('fire-test: markSheet failed', e));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('fire-test: sheet append failed', { id: test.id, message });
    await deps.markSheet(test.id, false, message).catch(() => undefined);
    await safeSend(deps, alertEmail(' Fire alarm test not in the sheet yet', [
      'A fire alarm test was saved to Firestore but could not be written to the sheet.',
      'The daily job will retry. If this repeats, check the service account still has access to the H&S drive.',
      '', `Test ID: ${test.id}`, `Error: ${message}`,
    ], TAG));
  }

  return { ok: true, test, emailedHs };
}

async function safeSend(deps: Pick<SubmitDeps, 'send'>, e: Email): Promise<void> {
  try { await deps.send(e); } catch (err) { console.error('fire-test: alert email failed', err); }
}

// --- Magic link -----------------------------------------------------------

export const SAME_ANSWER = 'If that address is on the testers list, we have emailed you a link. It works once, for 15 minutes.';

export interface LinkDeps {
  getTesters(): Promise<Tester[]>;
  recordLink(jti: string, email: string, expires: Date): Promise<void>;
  send(e: Email): Promise<void>;
}

/**
 * Emails a link only to an Active tester. Returns nothing the caller could show:
 * the route answers SAME_ANSWER whatever happens here, listed or not, success or
 * failure, so the response never says who is on the list.
 */
export async function requestLink(deps: LinkDeps, email: string, origin: string): Promise<'sent' | 'not-listed'> {
  const t = activeTester(await deps.getTesters(), email);
  if (!t) return 'not-listed';
  const { token, jti, expires } = issueLink(t.email);
  await deps.recordLink(jti, t.email, expires);
  try {
    await deps.send(linkEmail(t.email, `${origin}/fire-alarm-test/link?t=${encodeURIComponent(token)}`));
  } catch (err) {
    // The tester cannot sign in and will not know why; it@ must hear about it.
    // Rethrown so the route logs it; its answer to the browser stays SAME_ANSWER.
    await safeSend(deps, alertEmail(' Fire alarm test sign-in link FAILED', [
      `A sign-in link for ${t.email} could not be emailed. They cannot record a test until this is fixed.`,
      '', `Error: ${err instanceof Error ? err.message : String(err)}`,
    ], TAG));
    throw err;
  }
  return 'sent';
}

// --- Daily job ------------------------------------------------------------

export interface DailyDeps {
  unsyncedTests(): Promise<FireTest[]>;
  /** The per-test lease (`store.ts`), shared with the submit request. */
  claimSheetSync(id: string): Promise<boolean>;
  appendResponse(id: string, row: string[]): Promise<unknown>;
  markSheet(id: string, ok: boolean, error?: string | null): Promise<void>;
  /** Newest first, up to five: the reminder lists them, and the first is the last test. */
  recentTests(): Promise<FireTest[]>;
  overdueState(now: Date): Promise<{ watchingSince: Date; lastEmailAt: Date | null }>;
  /** Expiring send lease (`store.ts`): false if another run holds it or already sent. */
  claimOverdueEmail(seen: Date | null, now: Date): Promise<boolean>;
  /** Only after the email has really gone. */
  markOverdueEmailed(at: Date): Promise<void>;
  releaseOverdueEmail(): Promise<void>;
  getSettings(): Promise<FireSettings>;
  send(e: Email): Promise<void>;
  now(): Date;
  /** The Thursday rota reminder. Absent: no reminder (and the tests that predate it). */
  rota?: RotaDeps;
}

export interface RotaDeps {
  getRota(): Promise<RotaEntry[]>;
  callPoints(): Promise<CallPoint[]>;
  lastTestedByCallPoint(nos: string[]): Promise<{ callPointNo: string; at: Date }[]>;
  /** Once per Friday, with a lease (`store.ts`). */
  claimRotaReminder(fridayKey: string, now: Date): Promise<boolean>;
  markRotaReminded(fridayKey: string): Promise<void>;
  releaseRotaReminder(): Promise<void>;
  /** For the sign-in link in each email. */
  getTesters(): Promise<Tester[]>;
  recordLink(jti: string, email: string, expires: Date): Promise<void>;
  /** The Facilities Chat space. Absent (no webhook set): emailed to it instead. */
  postChat?(text: string): Promise<void>;
}

/** For the overdue email, which must go even if this cannot be worked out. */
async function dueCallPoint(r: RotaDeps | undefined): Promise<CallPoint | null> {
  if (!r) return null;
  try {
    const cps = await r.callPoints();
    return nextDue(cps, await r.lastTestedByCallPoint(cps.map((c) => c.no)));
  } catch (err) {
    console.error('fire-test: could not work out the next call point', err);
    return null;
  }
}

export type RotaReport =
  | { sent: 0; reason: 'not-reminder-day' | 'tested-this-week' | 'no-call-points' | 'claimed' | 'rota-unreadable' | 'failed' | 'off' }
  | { sent: number; reason: 'sent'; callPoint: string; fallback: boolean };

/**
 * Thursday morning: remind the group on the Rota tab for the call point due
 * tomorrow. The DRA's row is the Facilities Chat space; the businesses' are
 * emails, each with that person's own sign-in link. Nobody on it: the H&S
 * address, saying so. If nothing could be sent, Friday's run tries again. Never throws: a broken reminder must not stop the sheet
 * sync or the overdue email.
 */
export async function remindRota(
  deps: Pick<DailyDeps, 'send'> & { rota?: RotaDeps }, now: Date, lastTestAt: Date | null,
  alertTo: string, pageUrl: string,
): Promise<RotaReport> {
  const r = deps.rota;
  if (!r) return { sent: 0, reason: 'off' };
  const decision = rotaReminderDecision(now, lastTestAt);
  if (!decision.send) return { sent: 0, reason: decision.reason as 'not-reminder-day' | 'tested-this-week' };
  try {
    const cps = await r.callPoints();
    const history = await r.lastTestedByCallPoint(cps.map((c) => c.no));
    const due = nextDue(cps, history);
    if (!due) return { sent: 0, reason: 'no-call-points' };
    let entries: RotaEntry[];
    try {
      entries = await r.getRota();
    } catch (err) {
      console.error('fire-test: could not read Rota', err);
      await safeSend(deps, alertEmail(' Fire alarm Rota unreadable', [
        "The Thursday rota reminder could not read the Rota tab, so nobody was reminded about this week's test.",
        ...(decision.late ? [] : ['It tries once more tomorrow morning.']),
        '', `Error: ${err instanceof Error ? err.message : String(err)}`,
      ], TAG));
      return { sent: 0, reason: 'rota-unreadable' };
    }
    if (!(await r.claimRotaReminder(decision.fridayKey, now))) return { sent: 0, reason: 'claimed' };
    const people = rotaFor(entries, due.no);
    const fallback = people.length === 0;
    const lastTested = history.filter((h) => h.callPointNo === due.no)
      .reduce<Date | null>((a, h) => (!a || h.at > a ? h.at : a), null);
    const base = { callPoint: due, friday: decision.friday, late: decision.late, lastTested, pageUrl };
    const failed: string[] = [];
    const problems: string[] = [];
    let sent = 0;
    const email = async (e: Email): Promise<void> => {
      try {
        await deps.send(e);
        sent += 1;
      } catch (err) {
        console.error('fire-test: rota reminder failed', { to: e.to, err });
        failed.push(e.to);
      }
    };

    if (fallback) await email(rotaReminderEmail({ ...base, to: alertTo, name: '', fallback }));

    if (people.some((p) => p.channel === 'chat')) {
      let posted = false;
      if (r.postChat) {
        try {
          await r.postChat(rotaChatText(base));
          posted = true;
          sent += 1;
        } catch (err) {
          console.error('fire-test: Chat post failed', err);
          problems.push(`The post to the Facilities Chat space failed (${err instanceof Error ? err.message : String(err)}), so it was emailed to ${FACILITIES_EMAIL} instead.`);
        }
      }
      if (!posted) await email(rotaReminderEmail({ ...base, to: FACILITIES_EMAIL, name: '', organisation: 'DRA' }));
    }

    const emailed = people.filter((p) => p.channel === 'email');
    // A Testers read that fails costs people the link, not the reminder.
    const testers = emailed.length ? await r.getTesters().catch((err) => {
      console.error('fire-test: could not read Testers', err);
      return null;
    }) : null;
    for (const p of emailed) {
      let signInUrl: string | null = null;
      if (!isWorkspaceEmail(p.email)) {
        if (testers && !activeTester(testers, p.email)) {
          problems.push(`${p.email} is on the Rota tab but is not an Active tester, so their reminder had no sign-in link and they cannot open the page. Add them to the Testers tab.`);
        } else if (testers) {
          try {
            const { token, jti, expires } = issueLink(p.email, now, REMINDER_LINK_MINUTES);
            await r.recordLink(jti, p.email, expires);
            signInUrl = `${pageUrl}/link?t=${encodeURIComponent(token)}`;
          } catch (err) {
            console.error('fire-test: could not issue a reminder link', { to: p.email, err });
          }
        }
      }
      await email(rotaReminderEmail({
        ...base, to: p.email, name: p.name, organisation: p.organisation, signInUrl,
        sharedWith: emailed.filter((o) => o !== p).map((o) => o.name || o.email),
      }));
    }
    if (sent === 0) {
      await r.releaseRotaReminder().catch((e) => console.error('fire-test: could not release rota lease', e));
    } else {
      await r.markRotaReminded(decision.fridayKey).catch((e) => console.error('fire-test: could not record rota reminder', e));
    }
    if (failed.length) problems.unshift(`It could not be sent to: ${failed.join(', ')}.`);
    if (problems.length) {
      await safeSend(deps, alertEmail(' Fire alarm rota reminder problem', [
        `The reminder about this week's test (call point ${due.no}) had a problem.`, '', ...problems,
        ...(sent === 0 && !decision.late ? ['', 'Nobody was reminded. It tries once more tomorrow morning.'] : []),
      ], TAG));
    }
    return sent ? { sent, reason: 'sent', callPoint: due.no, fallback } : { sent: 0, reason: 'failed' };
  } catch (err) {
    console.error('fire-test: rota reminder step failed', err);
    return { sent: 0, reason: 'failed' };
  }
}

export async function runDaily(deps: DailyDeps, pageUrl: string): Promise<{
  synced: number; syncFailed: number; overdue: { sent: boolean; daysOverdue: number }; rota: RotaReport;
}> {
  let synced = 0; let syncFailed = 0;
  for (const t of await deps.unsyncedTests()) {
    // Skipped if a submit request is still appending it (or another run is).
    if (!(await deps.claimSheetSync(t.id).catch(() => false))) continue;
    try {
      await deps.appendResponse(t.id, rowFor(t));
      await deps.markSheet(t.id, true);
      synced += 1;
    } catch (err) {
      syncFailed += 1;
      const message = err instanceof Error ? err.message : String(err);
      console.error('fire-test: retry append failed', { id: t.id, message });
      await deps.markSheet(t.id, false, message).catch(() => undefined);
    }
  }
  if (syncFailed > 0) {
    await safeSend(deps, alertEmail(' Fire alarm tests still not in the sheet', [
      `${syncFailed} fire alarm test(s) are in Firestore but could not be written to the sheet.`,
      'Check the fire-test service account is still a member of the H&S shared drive.',
    ], TAG));
  }

  const now = deps.now();
  // A Sheets outage must not silence the reminder: the last test is in Firestore,
  // so carry on with the defaults and tell it@.
  let settings: FireSettings;
  try {
    settings = await deps.getSettings();
  } catch (err) {
    console.error('fire-test: could not read Settings', err);
    settings = { panelCode: null, alertEmail: DEFAULT_ALERT_EMAIL, overdueAlertDays: DEFAULT_OVERDUE_ALERT_DAYS };
    await safeSend(deps, alertEmail(' Fire alarm test Settings unreadable', [
      'The daily fire alarm job could not read the Settings tab, so the overdue check used the defaults',
      `(${DEFAULT_OVERDUE_ALERT_DAYS} days after a missed Friday, ${DEFAULT_ALERT_EMAIL}). Check the service account can still open the sheet.`,
      '', `Error: ${err instanceof Error ? err.message : String(err)}`,
    ], TAG));
  }
  const recent = await deps.recentTests();
  const last = recent[0] ?? null;
  const state = await deps.overdueState(now);
  const decision = overdueDecision({
    now, lastTestAt: last?.at ?? null, watchingSince: state.watchingSince,
    lastEmailAt: state.lastEmailAt, alertDays: settings.overdueAlertDays,
  });
  let sent = false;
  if (decision.send && await deps.claimOverdueEmail(state.lastEmailAt, now)) {
    // lastEmailAt moves only below, once the email has gone (see claimOverdueEmail).
    try {
      await deps.send(overdueEmail({
        to: settings.alertEmail, friday: decision.friday, daysOverdue: decision.daysOverdue,
        due: await dueCallPoint(deps.rota), recent, pageUrl,
      }));
      sent = true;
    } catch (err) {
      console.error('fire-test: overdue email failed', err);
      await deps.releaseOverdueEmail()
        .catch((e) => console.error('fire-test: could not release overdue lease', e));
      await safeSend(deps, alertEmail(' Fire alarm overdue email FAILED', [
        `The test due ${londonShortDay(decision.friday)} has not been logged, and the email about it to ${settings.alertEmail} could not be sent.`,
        'The job tries again tomorrow morning.',
      ], TAG));
    }
  }
  if (sent) {
    // If this fails the lease still expires, and a later run may send again:
    // a duplicate reminder is better than a missed one.
    await deps.markOverdueEmailed(now).catch((e) => console.error('fire-test: could not record overdue email', e));
  }
  const rota = await remindRota(deps, now, last?.at ?? null, settings.alertEmail, pageUrl);
  return { synced, syncFailed, overdue: { sent, daysOverdue: decision.send ? decision.daysOverdue : 0 }, rota };
}
