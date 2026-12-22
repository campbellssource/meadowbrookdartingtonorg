import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  validateForm, outcomeOf, rowFor, nextDue, recentFor, overdueDecision, fillCode,
  londonStamp, RESPONSE_HEADERS, DAY_MS,
} from '../src/lib/fire-test/log.ts';
import type { CallPoint, FireTest, PastTest } from '../src/lib/fire-test/log.ts';
import {
  signSession, verifySession, issueLink, verifyLink, isWorkspaceEmail, FIRETEST_COOKIE,
} from '../src/lib/fire-test/auth.ts';
import type { Tester } from '../src/lib/fire-test/auth.ts';
import { signSession as signAdmin, verifySession as verifyAdmin, ADMIN_COOKIE } from '../src/lib/booking/admin-auth.ts';
import { parseTesters, parseSettings, withTimeout } from '../src/lib/fire-test/sheet.ts';
import { submitTest, requestLink, runDaily, SAME_ANSWER } from '../src/lib/fire-test/service.ts';
import type { Email } from '../src/lib/booking/email.ts';
import { faultEmail, overdueEmail } from '../src/lib/fire-test/email.ts';

let prev: string | undefined; let prevList: string | undefined;
before(() => {
  prev = process.env.BOOKING_MAGIC_LINK_SECRET;
  prevList = process.env.BOOKING_ADMIN_EMAILS;
  process.env.BOOKING_MAGIC_LINK_SECRET = 'firetest-test-secret-at-least-32-bytes!';
  process.env.BOOKING_ADMIN_EMAILS = 'ext@example.com,staff@meadowbrookdartington.org';
});
after(() => {
  if (prev === undefined) delete process.env.BOOKING_MAGIC_LINK_SECRET; else process.env.BOOKING_MAGIC_LINK_SECRET = prev;
  if (prevList === undefined) delete process.env.BOOKING_ADMIN_EMAILS; else process.env.BOOKING_ADMIN_EMAILS = prevList;
});

const CPS: CallPoint[] = [
  { no: '2', location: 'Main entrance', area: 'DRA' },
  { no: '12', location: 'Pool side fire exit', area: 'DRA' },
  { no: '16', location: 'Restaurant entrance', area: 'Pizza Logica' },
];

const good = {
  name: 'Sam Tester', organisation: 'DRA', callPoint: '12',
  callPointOk: 'yes', alarmSounded: 'yes',
};

const testers: Tester[] = [
  { email: 'ext@example.com', name: 'Ext Person', organisation: 'Things Happen Here', active: true },
  { email: 'gone@example.com', name: 'Gone', organisation: 'Pizza Logica', active: false },
];

describe('the form', () => {
  test('a good test is a Pass with no fault', () => {
    const v = validateForm(good, CPS);
    assert.ok(v.ok);
    assert.equal(v.test.outcome, 'Pass');
    assert.equal(v.test.fault, false);
    assert.equal(v.test.callPointLocation, 'Pool side fire exit');
  });

  test('every field is required', () => {
    const v = validateForm({}, CPS);
    assert.ok(!v.ok);
    for (const k of ['name', 'organisation', 'callPoint', 'callPointOk', 'alarmSounded']) {
      assert.ok(v.errors[k], `${k} should be required`);
    }
  });

  test('any No requires a description of the fault', () => {
    const v = validateForm({ ...good, alarmSounded: 'no' }, CPS);
    assert.ok(!v.ok);
    assert.ok(v.errors.faults);
    const v2 = validateForm({ ...good, alarmSounded: 'no', faults: 'Sounder 3 silent' }, CPS);
    assert.ok(v2.ok);
    assert.equal(v2.test.outcome, 'Fail');
  });

  test('a damaged call point with a good test is a Pass that still counts as a fault', () => {
    const v = validateForm({ ...good, callPointOk: 'no', faults: 'Cover cracked' }, CPS);
    assert.ok(v.ok);
    assert.equal(v.test.outcome, 'Pass');
    assert.equal(v.test.fault, true);
  });

  test('an unknown call point is refused', () => {
    const v = validateForm({ ...good, callPoint: '99' }, CPS);
    assert.ok(!v.ok && v.errors.callPoint);
  });

  test('"Other" needs the organisation named', () => {
    assert.ok(!validateForm({ ...good, organisation: 'Other' }, CPS).ok);
    const v = validateForm({ ...good, organisation: 'Other', organisationOther: 'Scouts' }, CPS);
    assert.ok(v.ok && v.test.organisation === 'Other: Scouts');
  });

  test('identity and time cannot be supplied by the form', () => {
    const v = validateForm({ ...good, email: 'forged@evil.test', at: '2020-01-01', via: 'google' }, CPS);
    assert.ok(v.ok);
    assert.ok(!('email' in v.test) && !('at' in v.test) && !('via' in v.test));
  });

  test('outcome is Pass if the alarm went off; a damaged call point alone is not a Fail', () => {
    assert.equal(outcomeOf({ callPointOk: true, alarmSounded: true }), 'Pass');
    assert.equal(outcomeOf({ callPointOk: false, alarmSounded: true }), 'Pass');
    assert.equal(outcomeOf({ callPointOk: true, alarmSounded: false }), 'Fail');
  });
});

const sample = (over: Partial<FireTest> = {}): FireTest => ({
  id: 'id-1', at: new Date('2026-12-18T10:02:00Z'), email: 'sam@meadowbrookdartington.org', via: 'google',
  name: 'Sam', organisation: 'DRA', callPointNo: '12', callPointLocation: 'Pool side fire exit',
  checks: { callPointOk: true, alarmSounded: true },
  faults: '', actionTaken: '', outcome: 'Pass', fault: false, ...over,
});

describe('the logbook row', () => {
  test('has every logbook item as its own column', () => {
    for (const h of ['Timestamp', 'Name', 'Email', 'Organisation', 'Call point no.', 'Call point location', 'Outcome', 'Faults', 'Action taken', 'Sign-in method']) {
      assert.ok((RESPONSE_HEADERS as readonly string[]).includes(h), h);
    }
    const row = rowFor(sample());
    assert.equal(row.length, RESPONSE_HEADERS.length);
    assert.equal(row[RESPONSE_HEADERS.indexOf('Call point no.')], '12');
    assert.equal(row[RESPONSE_HEADERS.indexOf('Call point location')], 'Pool side fire exit');
    assert.equal(row[RESPONSE_HEADERS.indexOf('Outcome')], 'Pass');
    assert.equal(row[RESPONSE_HEADERS.indexOf('Test ID')], 'id-1');
  });

  test('timestamps are Europe/London, including in summer', () => {
    assert.equal(londonStamp(new Date('2026-12-18T10:02:00Z')), '2026-12-18 10:02');
    assert.equal(londonStamp(new Date('2026-07-03T09:00:00Z')), '2026-07-03 10:00');
  });

  test('free text cannot become a formula', () => {
    const row = rowFor(sample({ faults: '=HYPERLINK("http://x")', name: '+44' }));
    assert.equal(row[RESPONSE_HEADERS.indexOf('Faults')], '\'=HYPERLINK("http://x")');
    assert.equal(row[RESPONSE_HEADERS.indexOf('Name')], "'+44");
  });
});

describe('rotation and history', () => {
  const past = (no: string, iso: string): PastTest => ({
    at: new Date(iso), callPointNo: no, callPointLocation: `CP ${no}`, outcome: 'Pass', organisation: 'Pizza Logica', name: 'Pat',
  });

  test('never-tested call points come first, in listed order', () => {
    assert.equal(nextDue(CPS, [])?.no, '2');
    assert.equal(nextDue(CPS, [past('2', '2026-12-04T10:00:00Z')])?.no, '12');
  });

  test('otherwise the one tested longest ago', () => {
    const h = [past('2', '2026-12-04T10:00:00Z'), past('12', '2026-11-27T10:00:00Z'), past('16', '2026-12-11T10:00:00Z')];
    assert.equal(nextDue(CPS, h)?.no, '12');
  });

  test('last 5, newest first; names only for Workspace viewers', () => {
    const h = Array.from({ length: 7 }, (_, i) => past('2', `2026-12-0${i + 1}T10:00:00Z`));
    const ext = recentFor(h, false);
    assert.equal(ext.length, 5);
    assert.ok(ext[0].when.includes('7 Dec'));
    assert.ok(ext.every((r) => !('name' in r)), 'external testers must not see names');
    assert.ok(recentFor(h, true).every((r) => r.name === 'Pat'));
  });
});

describe('overdue', () => {
  // Fri 18 Dec 2026 is the Friday in question; the job runs at 20:00 London.
  const night = (day: string) => new Date(`${day}T20:00:00Z`);
  const base = { watchingSince: new Date('2026-11-01'), lastEmailAt: null, alertDays: 2 };
  const LAST = new Date('2026-12-11T10:00:00Z');

  test('two days after a missed Friday: Sunday, not before', () => {
    const on = (d: string) => overdueDecision({ ...base, lastTestAt: LAST, now: night(d) });
    assert.equal(on('2026-12-18').send, false);
    assert.equal(on('2026-12-19').send, false);
    const r = on('2026-12-20');
    assert.equal(r.send, true);
    assert.equal(r.daysOverdue, 2);
    assert.equal(r.friday.toISOString().slice(0, 10), '2026-12-18');
  });

  test('any test in that Monday-to-Sunday week, or later, settles it', () => {
    for (const at of ['2026-12-14T00:30:00Z', '2026-12-18T21:30:00Z', '2026-12-20T09:00:00Z']) {
      assert.equal(overdueDecision({ ...base, lastTestAt: new Date(at), now: night('2026-12-20') }).send, false, at);
    }
    assert.equal(overdueDecision({ ...base, lastTestAt: new Date('2026-12-13T22:00:00Z'), now: night('2026-12-20') }).send, true);
    assert.equal(overdueDecision({ ...base, lastTestAt: new Date('2026-12-21T09:00:00Z'), now: night('2026-12-21') }).send, false);
  });

  test('once per missed Friday; a failed Sunday is retried on Monday', () => {
    const lastTestAt = LAST;
    assert.equal(overdueDecision({ ...base, lastTestAt, now: night('2026-12-21') }).send, true, 'Sunday did not send');
    const lastEmailAt = night('2026-12-20');
    for (const d of ['2026-12-21', '2026-12-24', '2026-12-26']) {
      assert.equal(overdueDecision({ ...base, lastTestAt, lastEmailAt, now: night(d) }).send, false, d);
    }
    assert.equal(overdueDecision({ ...base, lastTestAt, lastEmailAt, now: night('2026-12-27') }).send, true);
  });

  test('H&S is never told before the group was reminded', () => {
    // Tested early (Tue 15 Dec). The old 8-day rule would have alerted on Wed 23rd.
    const lastTestAt = new Date('2026-12-15T13:38:00Z');
    let reminded = false;
    for (let d = 16; d <= 27; d += 1) {
      const now = night(`2026-12-${d}`);
      if (rotaReminderDecision(now, lastTestAt).send) reminded = true;
      const { send } = overdueDecision({ ...base, lastTestAt, now });
      assert.ok(!send || reminded, `alerted on ${d} Dec before any reminder`);
      assert.equal(send, d === 27);
    }
  });

  test('a longer alert_days waits that long, and still sends once', () => {
    const on = (d: string, alertDays: number, lastEmailAt: Date | null = null) =>
      overdueDecision({ ...base, alertDays, lastTestAt: LAST, lastEmailAt, now: night(d) });
    assert.equal(on('2026-12-21', 4).send, false, '3 days late');
    assert.deepEqual([on('2026-12-22', 4).send, on('2026-12-22', 4).daysOverdue], [true, 4]);
    assert.equal(on('2026-12-23', 4, night('2026-12-22')).send, false);
    for (let days = 1; days <= 16; days += 1) {
      for (let d = 12; d <= 31; d += 1) assert.ok(on(`2026-12-${d}`, days).daysOverdue >= days);
    }
  });

  test('Fridays before the check started watching do not count', () => {
    const watchingSince = new Date('2026-12-19T09:00:00Z');
    assert.equal(overdueDecision({ ...base, watchingSince, lastTestAt: null, now: night('2026-12-20') }).send, false);
    assert.equal(overdueDecision({ ...base, watchingSince, lastTestAt: null, now: night('2026-12-27') }).send, true);
  });
});

describe('sessions', () => {
  test('a Workspace session survives; a non-Workspace "google" session does not', () => {
    const c = signSession({ email: 'Sam@MeadowbrookDartington.org', name: 'Sam', org: 'DRA', via: 'google' });
    assert.equal(verifySession(c, [])?.email, 'sam@meadowbrookdartington.org');
    const forged = signSession({ email: 'sam@gmail.com', name: 'Sam', org: 'DRA', via: 'google' });
    assert.equal(verifySession(forged, []), null);
  });

  test('an external session needs the tester still Active, read fresh each time', () => {
    const c = signSession({ email: 'ext@example.com', name: 'Ext', org: 'Things Happen Here', via: 'email-link' });
    assert.equal(verifySession(c, testers)?.isWorkspace, false);
    const deactivated = testers.map((t) => ({ ...t, active: false }));
    assert.equal(verifySession(c, deactivated), null, 'Active = FALSE must lock out an existing session');
    assert.equal(verifySession(c, []), null, 'removing the row must lock them out');
  });

  test('expires after 30 days', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const c = signSession({ email: 'sam@meadowbrookdartington.org', name: '', org: 'DRA', via: 'google' }, now);
    assert.ok(verifySession(c, [], new Date(now.getTime() + 29 * DAY_MS)));
    assert.equal(verifySession(c, [], new Date(now.getTime() + 30 * DAY_MS)), null);
  });

  test('tampering is refused', () => {
    const c = signSession({ email: 'ext@example.com', name: '', org: '', via: 'email-link' });
    const [body, sig] = c.split('.');
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    const evil = Buffer.from(JSON.stringify({ ...payload, via: 'google', email: 'x@meadowbrookdartington.org' })).toString('base64url');
    assert.equal(verifySession(`${evil}.${sig}`, testers), null);
  });

  test('mb_firetest and mb_admin are not interchangeable', () => {
    assert.notEqual(FIRETEST_COOKIE, ADMIN_COOKIE);
    const admin = signAdmin('staff@meadowbrookdartington.org');
    assert.equal(verifySession(admin, testers), null);
    const fire = signSession({ email: 'staff@meadowbrookdartington.org', name: '', org: 'DRA', via: 'google' });
    assert.equal(verifyAdmin(fire), null);
  });

  test('domain check is a suffix match, not a substring one', () => {
    assert.equal(isWorkspaceEmail('a@meadowbrookdartington.org'), true);
    assert.equal(isWorkspaceEmail('a@meadowbrookdartington.org.evil.test'), false);
    assert.equal(isWorkspaceEmail('a@evilmeadowbrookdartington.org'), false);
  });
});

describe('magic links', () => {
  test('valid for 15 minutes', () => {
    const now = new Date('2026-12-01T10:00:00Z');
    const { token } = issueLink('ext@example.com', now);
    assert.ok(verifyLink(token, new Date(now.getTime() + 14 * 60_000)).ok);
    const late = verifyLink(token, new Date(now.getTime() + 15 * 60_000));
    assert.ok(!late.ok && late.reason === 'expired');
  });

  test('a link is not a session, and a session is not a link', () => {
    const { token } = issueLink('ext@example.com');
    assert.equal(verifySession(token, testers), null);
    const s = signSession({ email: 'ext@example.com', name: '', org: '', via: 'email-link' });
    assert.ok(!verifyLink(s).ok);
  });

  test('sends only to Active testers, and says nothing either way', async () => {
    const sent: Email[] = []; const recorded: string[] = [];
    const deps = {
      getTesters: async () => testers,
      recordLink: async (jti: string) => { recorded.push(jti); },
      send: async (e: Email) => { sent.push(e); },
    };
    assert.equal(await requestLink(deps, 'EXT@example.com', 'https://x'), 'sent');
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /https:\/\/x\/fire-alarm-test\/link\?t=/);
    assert.equal(await requestLink(deps, 'gone@example.com', 'https://x'), 'not-listed');
    assert.equal(await requestLink(deps, 'stranger@example.com', 'https://x'), 'not-listed');
    assert.equal(sent.length, 1);
    assert.equal(recorded.length, 1);
    assert.ok(SAME_ANSWER.length > 0);
  });
});

describe('sheet parsing', () => {
  test('Testers: lower-cased, Active read loosely, blanks skipped', () => {
    const t = parseTesters([
      ['Email', 'Name', 'Organisation', 'Active'],
      [' Pat@Example.com ', 'Pat', 'Pizza Logica', 'TRUE'],
      ['off@example.com', 'Off', 'DRA', 'FALSE'],
      ['', 'No email', '', 'TRUE'],
    ]);
    assert.deepEqual(t.map((x) => [x.email, x.active]), [['pat@example.com', true], ['off@example.com', false]]);
  });

  test('Settings: defaults when cells are missing or bad', () => {
    const s = parseSettings([['Key', 'Value'], ['panel_code', ''], ['overdue_alert_days', 'x']]);
    assert.equal(s.panelCode, null);
    assert.equal(s.overdueAlertDays, 2);
    assert.equal(s.alertEmail, 'healthandsafety@meadowbrookdartington.org');
    const s2 = parseSettings([['Key', 'Value'], ['panel_code', 'TEST-0000'], ['overdue_alert_days', '3'], ['overdue_days', '8'], ['alert_email', 'hs@example.com']]);
    assert.deepEqual(s2, { panelCode: 'TEST-0000', overdueAlertDays: 3, alertEmail: 'hs@example.com' });
  });

  test('{code} is substituted at view time', () => {
    assert.equal(fillCode('enter **{code}** then {code}', 'TEST-0000'), 'enter **TEST-0000** then TEST-0000');
    assert.match(fillCode('{code}', null), /unavailable/);
  });
});

describe('submitting', () => {
  const who = { email: 'ext@example.com', name: 'Ext', org: 'Things Happen Here', via: 'email-link' as const, isWorkspace: false };
  const make = (over: Partial<Record<'save' | 'append', () => Promise<void>>> = {}) => {
    const log: string[] = []; const sent: Email[] = [];
    const deps = {
      saveTest: over.save ?? (async (t: FireTest) => { log.push(`save:${t.email}`); }),
      appendResponse: over.append ?? (async () => { log.push('append'); }),
      markSheet: async (_id: string, ok: boolean) => { log.push(`mark:${ok}`); },
      send: async (e: Email) => { sent.push(e); },
      now: () => new Date('2026-12-18T10:00:00Z'),
    };
    return { deps, log, sent };
  };

  test('Firestore, then the sheet; email comes from the session, not the form', async () => {
    const { deps, log, sent } = make();
    const r = await submitTest(deps, who, { ...good, email: 'forged@evil.test' }, CPS, { alertEmail: 'hs@x' });
    assert.ok(r.ok);
    assert.deepEqual(log, ['save:ext@example.com', 'append', 'mark:true']);
    assert.equal(r.test.email, 'ext@example.com');
    assert.equal(sent.length, 0);
  });

  test('a fault reaches H&S even when the sheet is stalled', async () => {
    let appendCalledAfterEmail = false; let emailed = false;
    const { deps, sent } = make({ append: async () => { appendCalledAfterEmail = emailed; throw new Error('timed out'); } });
    const send = deps.send;
    deps.send = async (e: Email) => { if (e.to === 'hs@x') emailed = true; await send(e); };
    const r = await submitTest(deps, who, { ...good, alarmSounded: 'no', faults: 'Fault light on' }, CPS, { alertEmail: 'hs@x' });
    assert.ok(r.ok && r.emailedHs);
    assert.ok(appendCalledAfterEmail, 'fault email goes before the sheet append');
    assert.ok(sent.some((e) => e.to === 'hs@x'));
  });

  test('a No emails H&S', async () => {
    const { deps, sent } = make();
    const r = await submitTest(deps, who, { ...good, alarmSounded: 'no', faults: 'Fault light on' }, CPS, { alertEmail: 'hs@x' });
    assert.ok(r.ok && r.emailedHs);
    assert.equal(sent[0].to, 'hs@x');
    assert.match(sent[0].subject, /FAILED/);
    assert.match(sent[0].text, /Fault light on/);
  });

  test('a sheet failure keeps the test, tells it@, and still succeeds for the tester', async () => {
    const { deps, log, sent } = make({ append: async () => { throw new Error('403'); } });
    const r = await submitTest(deps, who, good, CPS, { alertEmail: 'hs@x' });
    assert.ok(r.ok);
    assert.ok(log.includes('mark:false'));
    assert.equal(sent[0].to, 'it@meadowbrookdartington.org');
  });

  test('a Firestore failure is reported to the tester', async () => {
    const { deps } = make({ save: async () => { throw new Error('down'); } });
    const r = await submitTest(deps, who, good, CPS, { alertEmail: 'hs@x' });
    assert.ok(!r.ok && r.status === 500);
  });
});

describe('the daily job', () => {
  test('retries unsynced rows and sends the overdue email once', async () => {
    const sent: Email[] = []; let emailedAt: Date | null = null; const marks: boolean[] = [];
    const deps = {
      unsyncedTests: async () => [sample()],
      claimSheetSync: async () => true,
      appendResponse: async () => undefined,
      markSheet: async (_: string, ok: boolean) => { marks.push(ok); },
      recentTests: async () => [sample({ at: new Date('2026-11-27T10:00:00Z') })],
      overdueState: async () => ({ watchingSince: new Date('2026-11-01'), lastEmailAt: emailedAt }),
      claimOverdueEmail: async (seen: Date | null) => (seen?.getTime() ?? null) === (emailedAt?.getTime() ?? null),
      markOverdueEmailed: async (d: Date) => { emailedAt = d; },
      releaseOverdueEmail: async () => undefined,
      getSettings: async () => ({ panelCode: null, alertEmail: 'hs@x', overdueAlertDays: 2 }),
      send: async (e: Email) => { sent.push(e); },
      now: () => new Date('2026-12-10T08:00:00Z'),
    };
    const r = await runDaily(deps, 'https://x/fire-alarm-test');
    assert.equal(r.synced, 1);
    assert.deepEqual(marks, [true]);
    assert.ok(r.overdue.sent);
    assert.equal(sent[0].to, 'hs@x');
    const again = await runDaily({ ...deps, unsyncedTests: async () => [] }, 'https://x');
    assert.equal(again.overdue.sent, false);
  });
});

describe('review fixes', () => {
  const daily = (over: Record<string, unknown> = {}) => {
    const sent: Email[] = []; const appended: string[] = [];
    const deps = {
      unsyncedTests: async () => [sample()],
      claimSheetSync: async () => true,
      appendResponse: async (id: string) => { appended.push(id); },
      markSheet: async () => undefined,
      recentTests: async () => [sample({ at: new Date('2026-11-27T10:00:00Z') })],
      overdueState: async () => ({ watchingSince: new Date('2026-11-01'), lastEmailAt: null }),
      claimOverdueEmail: async () => true,
      markOverdueEmailed: async () => undefined,
      releaseOverdueEmail: async () => undefined,
      getSettings: async () => ({ panelCode: null, alertEmail: 'hs@x', overdueAlertDays: 2 }),
      send: async (e: Email) => { sent.push(e); },
      now: () => new Date('2026-12-10T08:00:00Z'),
      ...over,
    };
    return { deps, sent, appended };
  };

  test('the daily job skips a test whose lease someone else holds', async () => {
    const { deps, appended } = daily({ claimSheetSync: async () => false });
    const r = await runDaily(deps, 'https://x');
    assert.equal(appended.length, 0);
    assert.equal(r.synced, 0);
    assert.equal(r.syncFailed, 0);
  });

  test('unreadable Settings still sends the overdue email, to the default, and tells it@', async () => {
    const { deps, sent } = daily({ getSettings: async () => { throw new Error('403'); } });
    const r = await runDaily(deps, 'https://x');
    assert.ok(r.overdue.sent);
    assert.ok(sent.some((e) => e.to === 'it@meadowbrookdartington.org' && /Settings/.test(e.subject)));
    assert.ok(sent.some((e) => e.to === 'healthandsafety@meadowbrookdartington.org'));
  });

  test('a run that loses the overdue claim does not send', async () => {
    const { deps, sent } = daily({ claimOverdueEmail: async () => false });
    const r = await runDaily(deps, 'https://x');
    assert.equal(r.overdue.sent, false);
    assert.equal(sent.filter((e) => e.to === 'hs@x').length, 0);
  });

  test('a failed overdue send frees the lease and records nothing', async () => {
    let released = 0; const marked: Date[] = [];
    const { deps } = daily({
      send: async (e: Email) => { if (e.to === 'hs@x') throw new Error('brevo down'); },
      releaseOverdueEmail: async () => { released += 1; },
      markOverdueEmailed: async (d: Date) => { marked.push(d); },
    });
    const r = await runDaily(deps, 'https://x');
    assert.equal(r.overdue.sent, false);
    assert.equal(released, 1);
    assert.equal(marked.length, 0, 'lastEmailAt must only move after a real send');
  });

  test('a sent overdue email is recorded after the send, not before', async () => {
    const order: string[] = [];
    const { deps } = daily({
      claimOverdueEmail: async () => { order.push('claim'); return true; },
      send: async (e: Email) => { if (e.to === 'hs@x') order.push('send'); },
      markOverdueEmailed: async () => { order.push('mark'); },
    });
    await runDaily(deps, 'https://x');
    assert.deepEqual(order, ['claim', 'send', 'mark']);
  });

  test('next due uses each point\'s latest test, however old', () => {
    const cps = [{ no: '2', location: 'A' }, { no: '12', location: 'B' }, { no: '15', location: 'C' }] as CallPoint[];
    const last = [
      { callPointNo: '2', at: new Date('2026-12-01') },
      { callPointNo: '12', at: new Date('2024-01-01') }, // long ago, outside any recent window
      { callPointNo: '15', at: new Date('2026-11-01') },
    ];
    assert.equal(nextDue(cps, last)?.no, '12');
    assert.equal(nextDue(cps, last.slice(1))?.no, '2', 'never tested beats everything');
  });

  test('a failed link email alerts it@ and is rethrown', async () => {
    const sent: Email[] = [];
    const deps = {
      getTesters: async () => [{ email: 'ext@example.com', name: 'E', organisation: 'Other', active: true }],
      recordLink: async () => undefined,
      send: async (e: Email) => { if (e.to === 'ext@example.com') throw new Error('brevo down'); sent.push(e); },
    };
    await assert.rejects(requestLink(deps, 'ext@example.com', 'https://x'), /brevo down/);
    assert.equal(sent[0].to, 'it@meadowbrookdartington.org');
  });

  test('no cookie is "signed out" even with no secret set', async () => {
    const before = process.env.BOOKING_MAGIC_LINK_SECRET;
    delete process.env.BOOKING_MAGIC_LINK_SECRET;
    try {
      assert.equal(verifyAdmin(undefined), null);
      assert.equal(verifySession(undefined, []), null);
    } finally {
      if (before !== undefined) process.env.BOOKING_MAGIC_LINK_SECRET = before;
    }
  });
});

describe('reminder email', () => {
  const late = { to: 'hs@x', friday: new Date('2026-12-11T12:00:00Z'), daysOverdue: 2, due: CPS[2], pageUrl: 'https://x/fire-alarm-test' };
  test('lists the last tests, names first, and links to the page', () => {
    const tests = [
      sample({ name: 'Ada Tester', organisation: 'Things Happen Here', at: new Date('2026-12-04T10:00:00Z') }),
      sample({ name: 'Bo Smith', outcome: 'Fail', at: new Date('2026-11-27T10:00:00Z') }),
    ];
    const e = overdueEmail({ ...late, recent: tests });
    assert.match(e.subject, /Test due Fri 11 Dec is 2 days overdue \(call point 16, Pizza Logica\)/);
    assert.match(e.text, /The last 2 tests:/);
    assert.match(e.text, /- Ada Tester \(Things Happen Here\) — call point/);
    assert.match(e.text, /Bo Smith .*: Fail/);
    assert.match(e.html, /<strong style="font-size:16px;">Ada Tester<\/strong>/);
    assert.match(e.html, /href="https:\/\/x\/fire-alarm-test"/);
    assert.match(overdueEmail({ ...late, due: null, recent: [] }).text, /No test has been logged/);
  });

  test('the fault email leads with who tested', () => {
    const e = faultEmail(sample({ name: 'Ada Tester', outcome: 'Fail', fault: true }), 'hs@x');
    assert.match(e.subject, /Ada Tester/);
    assert.match(e.html, /Tested by <strong>Ada Tester<\/strong>/);
  });
});

describe('Sheets time limit', () => {
  test('withTimeout rejects a stalled call', async () => {
    await assert.rejects(withTimeout(new Promise(() => undefined), 20, 'Sheets read'), /timed out after 20 ms/);
    assert.equal(await withTimeout(Promise.resolve(7), 20, 'x'), 7);
  });
});

describe('the panel code stays out of the repo', () => {
  test('Keystatic holds the placeholder, not a code', () => {
    const yaml = readFileSync('src/content/fire-alarm-test.yaml', 'utf8');
    assert.match(yaml, /\{code\}/);
    assert.doesNotMatch(yaml, /panel_code/);
  });
});

import { videoFor } from '../src/lib/fire-test/video.ts';

test('videoFor turns any YouTube link into a nocookie embed, Shorts portrait', () => {
  const e = 'https://www.youtube-nocookie.com/embed/X7yPj6UgQXw?rel=0';
  assert.deepEqual(videoFor('https://youtube.com/shorts/X7yPj6UgQXw'), { kind: 'embed', src: e, portrait: true });
  assert.deepEqual(videoFor(' https://www.youtube.com/watch?v=X7yPj6UgQXw&t=3 '), { kind: 'embed', src: e, portrait: false });
  assert.deepEqual(videoFor('https://youtu.be/X7yPj6UgQXw?si=abc'), { kind: 'embed', src: e, portrait: false });
  assert.deepEqual(videoFor('https://www.youtube-nocookie.com/embed/X7yPj6UgQXw'), { kind: 'embed', src: e, portrait: false });
  assert.deepEqual(videoFor('/videos/how.mp4'), { kind: 'file', src: '/videos/how.mp4', portrait: false });
  for (const bad of ['', 'http://youtu.be/X7yPj6UgQXw', 'https://evil.com/shorts/X7yPj6UgQXw',
    'https://youtube.com/shorts/short', 'javascript:alert(1)', '/../secret.mp4']) assert.equal(videoFor(bad), null, bad);
});

import { padTo } from '../src/lib/fire-test/http.ts';

test('padTo waits out the rest of the minimum, and never when it has already passed', async () => {
  const slept: number[] = [];
  const sleep = async (ms: number) => { slept.push(ms); };
  await padTo(1000, 2500, () => 1400, sleep);
  await padTo(1000, 2500, () => 3600, sleep);
  await padTo(1000, 2500, () => 3500, sleep);
  assert.deepEqual(slept, [2100]);
});

import { parseRota } from '../src/lib/fire-test/sheet.ts';
import { rotaFor, rotaReminderDecision } from '../src/lib/fire-test/log.ts';
import { remindRota } from '../src/lib/fire-test/service.ts';
import { rotaChatText, rotaReminderEmail } from '../src/lib/fire-test/email.ts';

describe('the rota', () => {
  const header = ['Name', 'Email', 'Organisation', 'Call points', 'Active'];

  test('parseRota reads lists, "All", blanks, and skips rows without an email', () => {
    const r = parseRota([header,
      ['Ann', ' Ann@X.org ', 'DRA', 'All', 'TRUE'],
      ['Pat', 'pat@thh.org', 'Things Happen Here', '16, 21', ''],
      ['Lee', 'lee@pl.org', 'Pizza Logica', '16 and 21; 23/27', 'FALSE'],
      ['Sam', 'sam@x.org', 'DRA', '', 'yes'],
      ['No email', '', 'DRA', '2', 'TRUE'],
      ['Facilities', ' Chat ', 'DRA', '2, 23', 'TRUE'],
    ]);
    assert.equal(r.length, 5);
    assert.deepEqual(r[4], { name: 'Facilities', channel: 'chat', email: '', organisation: 'DRA', callPoints: ['2', '23'], active: true });
    assert.deepEqual(r[0], { name: 'Ann', channel: 'email', email: 'ann@x.org', organisation: 'DRA', callPoints: 'all', active: true });
    assert.deepEqual(r[1].callPoints, ['16', '21']);
    assert.equal(r[1].active, true, 'a blank Active counts as active');
    assert.deepEqual(r[2].callPoints, ['16', '21', '23', '27']);
    assert.equal(r[2].active, false);
    assert.equal(r[3].callPoints, 'all');
  });

  test('rotaFor picks active people for that call point, each address once', () => {
    const r = parseRota([header,
      ['Ann', 'ann@x.org', 'DRA', 'All', 'TRUE'],
      ['Pat', 'pat@thh.org', 'THH', '16', 'TRUE'],
      ['Off', 'off@x.org', 'DRA', '16', 'FALSE'],
      ['Ann again', 'ann@x.org', 'DRA', '16', 'TRUE'],
    ]);
    assert.deepEqual(rotaFor(r, '16').map((e) => e.email), ['ann@x.org', 'pat@thh.org']);
    assert.deepEqual(rotaFor(r, '2').map((e) => e.email), ['ann@x.org']);
  });

  test('the reminder goes on Thursday (London), for Friday, unless tested this week', () => {
    const thu = new Date('2026-12-17T20:00:00Z');
    assert.deepEqual(
      (({ send, reason, fridayKey }) => ({ send, reason, fridayKey }))(rotaReminderDecision(thu, new Date('2026-12-11T10:00:00Z'))),
      { send: true, reason: 'due', fridayKey: '2026-12-18' });
    assert.equal(rotaReminderDecision(thu, new Date('2026-12-15T10:00:00Z')).reason, 'tested-this-week');
    assert.equal(rotaReminderDecision(new Date('2026-12-16T20:00:00Z'), null).reason, 'not-reminder-day');
    // BST: 20:00 London on a Thursday in June is 19:00 UTC.
    assert.equal(rotaReminderDecision(new Date('2026-06-18T19:00:00Z'), null).reason, 'due');
  });

  const CP = [
    { no: '2', location: 'Main entrance', area: 'DRA' },
    { no: '16', location: 'Restaurant entrance', area: 'Pizza Logica' },
  ];
  const rotaDeps = (over: Record<string, unknown> = {}) => {
    const sent: Email[] = []; const marked: string[] = []; let released = 0;
    const links: { jti: string; email: string; expires: Date }[] = [];
    const deps = {
      send: async (e: Email) => { sent.push(e); },
      rota: {
        getRota: async () => parseRota([header, ['Pat Jones', 'pat@thh.org', 'Things Happen Here', '16', 'TRUE']]),
        callPoints: async () => CP,
        lastTestedByCallPoint: async () => [{ callPointNo: '2', at: new Date('2026-12-15T12:00:00Z') }],
        claimRotaReminder: async () => true,
        markRotaReminded: async (k: string) => { marked.push(k); },
        releaseRotaReminder: async () => { released += 1; },
        getTesters: async () => [{ email: 'pat@thh.org', name: 'Pat Jones', organisation: 'Things Happen Here', active: true }],
        recordLink: async (jti: string, email: string, expires: Date) => { links.push({ jti, email, expires }); },
        ...over,
      },
    };
    return { deps, sent, marked, links, get released() { return released; } };
  };
  const THU = new Date('2026-12-17T20:00:00Z');
  const LAST_WEEK = new Date('2026-12-10T10:00:00Z');

  test('reminds the people on the rota for the call point due tomorrow', async () => {
    const t = rotaDeps();
    const r = await remindRota(t.deps, THU, LAST_WEEK, 'hs@x', 'https://x/fire-alarm-test');
    assert.deepEqual(r, { sent: 1, reason: 'sent', callPoint: '16', fallback: false });
    assert.equal(t.sent[0].to, 'pat@thh.org');
    assert.match(t.sent[0].subject, /Your turn tomorrow \(Fri 18 Dec\): call point 16 – Restaurant entrance/);
    assert.match(t.sent[0].text, /^Hi Pat,/);
    assert.match(t.sent[0].text, /Pizza Logica's area/);
    assert.deepEqual(t.marked, ['2026-12-18']);
  });

  test('the email carries that person\'s own link: a week long, recorded, and a real sign-in link', async () => {
    const t = rotaDeps();
    await remindRota(t.deps, THU, LAST_WEEK, 'hs@x', 'https://x/fire-alarm-test');
    const token = new URL(t.sent[0].text.match(/https:\/\/x\/fire-alarm-test\/link\?t=\S+/)![0]).searchParams.get('t');
    const week = new Date(THU.getTime() + 6.9 * DAY_MS);
    const v = verifyLink(token, week);
    assert.ok(v.ok && v.email === 'pat@thh.org' && v.jti === t.links[0].jti);
    assert.equal(verifyLink(token, new Date(THU.getTime() + 7.1 * DAY_MS)).ok, false);
    assert.match(t.sent[0].text, /Things Happen Here's turn/);
  });

  test('two people in a group each get their own link and are told about each other', async () => {
    const t = rotaDeps({
      getRota: async () => parseRota([header, ['Ed', 'ed@thh.org', 'THH', '16', 'TRUE'], ['Jac', 'jac@thh.org', 'THH', '16', 'TRUE']]),
      getTesters: async () => ['ed', 'jac'].map((n) => ({ email: `${n}@thh.org`, name: n, organisation: 'THH', active: true })),
    });
    await remindRota(t.deps, THU, LAST_WEEK, 'hs@x', 'https://x');
    assert.deepEqual(t.links.map((l) => l.email), ['ed@thh.org', 'jac@thh.org']);
    assert.match(t.sent[0].text, /gone to Jac too/);
    assert.match(t.sent[1].text, /gone to Ed too/);
  });

  test('someone not on the Testers tab gets no link, and it@ is told', async () => {
    const t = rotaDeps({ getTesters: async () => [] });
    await remindRota(t.deps, THU, LAST_WEEK, 'hs@x', 'https://x');
    assert.equal(t.links.length, 0);
    assert.ok(!t.sent[0].text.includes('/link?t='));
    assert.ok(t.sent.some((e) => e.to === 'it@meadowbrookdartington.org' && /Testers tab/.test(e.text ?? '')));
  });

  test('the DRA\'s turn is a plain Chat post, never a sign-in link; other groups hear nothing', async () => {
    const posts: string[] = [];
    const rota = async () => parseRota([header, ['Facilities', 'Chat', 'DRA', '2', 'TRUE'], ['Pat', 'pat@thh.org', 'THH', '16', 'TRUE']]);
    const over = { getRota: rota, lastTestedByCallPoint: async () => [{ callPointNo: '16', at: LAST_WEEK }] };
    const t = rotaDeps({ ...over, postChat: async (x: string) => { posts.push(x); } });
    const r = await remindRota(t.deps, THU, LAST_WEEK, 'hs@x', 'https://x/fire-alarm-test');
    assert.deepEqual(r, { sent: 1, reason: 'sent', callPoint: '2', fallback: false });
    assert.equal(t.sent.length, 0);
    assert.match(posts[0], /call point 2 – Main entrance/);
    assert.match(posts[0], /🙋.*✅/);
    assert.ok(!posts[0].includes('/link'));

    // No webhook: emailed to the space. A failed post: the same, and it@ is told.
    const none = rotaDeps(over);
    await remindRota(none.deps, THU, LAST_WEEK, 'hs@x', 'https://x');
    assert.deepEqual(none.sent.map((e) => e.to), ['facilities@meadowbrookdartington.org']);
    const broken = rotaDeps({ ...over, postChat: async () => { throw new Error('Google Chat answered 404'); } });
    await remindRota(broken.deps, THU, LAST_WEEK, 'hs@x', 'https://x');
    assert.deepEqual(broken.sent.map((e) => e.to), ['facilities@meadowbrookdartington.org', 'it@meadowbrookdartington.org']);
  });

  test('every call point in the content belongs to a group, and they rotate in blocks', () => {
    const yaml = readFileSync('src/content/fire-alarm-test.yaml', 'utf8').split('callPoints:')[1];
    const cps = [...yaml.matchAll(/no: '(\d+)'\s+location: (.+)\s+area: (.+)/g)].map((m) => ({ no: m[1], location: m[2], area: m[3] }));
    const history: { at: Date; callPointNo: string }[] = [];
    const turns = Array.from({ length: 16 }, (_, w) => {
      const cp = nextDue(cps, history)!;
      history.push({ callPointNo: cp.no, at: new Date(THU.getTime() + w * 7 * DAY_MS) });
      return cp.area;
    });
    const cycle = ['DRA', 'DRA', 'DRA', 'DRA', 'Things Happen Here', 'Things Happen Here', 'Pizza Logica', 'Pizza Logica'];
    assert.deepEqual(turns, [...cycle, ...cycle]);
  });

  test('nobody on the rota for it: the H&S address, saying so', async () => {
    const t = rotaDeps({ getRota: async () => [] });
    const r = await remindRota(t.deps, THU, LAST_WEEK, 'hs@x', 'https://x');
    assert.equal(r.reason === 'sent' && r.fallback, true);
    assert.equal(t.sent[0].to, 'hs@x');
    assert.match(t.sent[0].subject, /Nobody on the rota/);
  });

  test('a Friday already reminded about (or being reminded) sends nothing', async () => {
    const t = rotaDeps({ claimRotaReminder: async () => false });
    assert.deepEqual(await remindRota(t.deps, THU, LAST_WEEK, 'hs@x', 'https://x'), { sent: 0, reason: 'claimed' });
    assert.equal(t.sent.length, 0);
  });

  test('every send failing frees the lease, records nothing, and tells it@', async () => {
    const t = rotaDeps();
    t.deps.send = async (e: Email) => { if (e.to === 'pat@thh.org') throw new Error('brevo down'); t.sent.push(e); };
    const r = await remindRota(t.deps, THU, LAST_WEEK, 'hs@x', 'https://x');
    assert.equal(r.reason, 'failed');
    assert.equal(t.released, 1);
    assert.equal(t.marked.length, 0);
    assert.ok(t.sent.some((e) => e.to === 'it@meadowbrookdartington.org' && /rota reminder problem/.test(e.subject)));
  });

  test('a Thursday that could not send is retried on Friday, worded for today, and only then', async () => {
    let remindedFor: string | null = null; let down = true;
    const t = rotaDeps({
      claimRotaReminder: async (k: string) => remindedFor !== k,
      markRotaReminded: async (k: string) => { remindedFor = k; },
    });
    const got: Email[] = [];
    t.deps.send = async (e: Email) => { if (down) throw new Error('brevo down'); got.push(e); };
    const run = (d: string) => remindRota(t.deps, new Date(`2026-12-${d}T20:00:00Z`), LAST_WEEK, 'hs@x', 'https://x');
    assert.equal((await run('17')).reason, 'failed');
    down = false;
    assert.equal((await run('18')).reason, 'sent');
    assert.match(got[0].subject, /Your turn today \(Fri 18 Dec\)/);
    assert.ok(!/tomorrow/i.test(got[0].text!));
    assert.equal((await run('18')).reason, 'claimed', 'a reminded Friday sends nothing more');
    assert.equal((await run('19')).reason, 'not-reminder-day');
  });

  test('an unreadable Rota tab tells it@ and claims nothing', async () => {
    let claimed = 0;
    const t = rotaDeps({ getRota: async () => { throw new Error('403'); }, claimRotaReminder: async () => { claimed += 1; return true; } });
    const r = await remindRota(t.deps, THU, LAST_WEEK, 'hs@x', 'https://x');
    assert.equal(r.reason, 'rota-unreadable');
    assert.equal(claimed, 0);
    assert.match(t.sent[0].subject, /Rota unreadable/);
  });

  test('not on a Thursday, and not without rota deps', async () => {
    const t = rotaDeps();
    assert.equal((await remindRota(t.deps, new Date('2026-12-16T20:00:00Z'), LAST_WEEK, 'hs@x', 'https://x')).reason, 'not-reminder-day');
    assert.equal((await remindRota({ send: t.deps.send }, THU, LAST_WEEK, 'hs@x', 'https://x')).reason, 'off');
  });

  test('the reminder email never contains a code-like Settings value and escapes names', () => {
    const e = rotaReminderEmail({ to: 'a@x', name: '<b>Al</b>', callPoint: CP[0], friday: new Date('2026-12-18T12:00:00Z'), lastTested: null, pageUrl: 'https://x' });
    assert.match(rotaChatText({ callPoint: CP[1], friday: new Date('2026-12-18T12:00:00Z'), pageUrl: 'https://x' }), /Pizza Logica's area/);
    assert.ok(!e.html.includes('<b>Al'));
    assert.match(e.text, /not been tested since the online log started/);
    assert.ok(!/area: let them know/.test(e.text), 'no area note for a DRA call point');
  });
});

import { londonDayWindow, roomsToday } from '../src/lib/fire-test/rooms.ts';

describe('rooms today', () => {
  const at = (t: string, day = '2026-12-18') => new Date(`${day}T${t}:00Z`);
  const b = (from: string, to: string) => ({ start: at(from), end: at(to) });
  const three = (lounge: ReturnType<typeof b>[] | null, studio: ReturnType<typeof b>[] = [], snooker: ReturnType<typeof b>[] = []) =>
    [{ name: 'Lounge', busy: lounge }, { name: 'Studio', busy: studio }, { name: 'Snooker Room', busy: snooker }];

  test('nothing left today: free, and finished bookings are not shown', () => {
    const r = roomsToday(three([b('08:00', '09:00')]), at('10:00'));
    assert.equal(r.status, 'free');
    assert.equal(r.headline, 'All the rooms are free for the rest of today.');
    assert.equal(r.rooms[0].text, 'Free for the rest of today');
    assert.equal(r.checkedAt, '10:00');
  });

  test('free now, until the first booking in any room', () => {
    const r = roomsToday(three([b('15:00', '16:00')], [b('12:00', '13:00')]), at('10:00'));
    assert.equal(r.headline, 'All the rooms are free until 12:00.');
    assert.equal(r.rooms[1].text, 'In use 12:00 to 13:00');
  });

  test('in use: says which, and the next time every room is free at once', () => {
    const r = roomsToday(three([b('09:00', '11:00'), b('14:00', '15:00')], [b('10:30', '12:00')]), at('10:45'));
    assert.equal(r.status, 'wait');
    assert.equal(r.headline, 'Not yet. The Lounge and Studio are in use. All the rooms are free from 12:00 to 14:00.');
    assert.equal(r.rooms[0].text, 'In use until 11:00, then 14:00 to 15:00');
  });

  test('a gap too short to test in is not offered', () => {
    const r = roomsToday(three([b('09:00', '11:00'), b('11:10', '12:00')]), at('10:00'));
    assert.match(r.headline, /free from 12:00\.$/);
    const soon = roomsToday(three([b('10:10', '12:00')]), at('10:00'));
    assert.equal(soon.headline, 'Not yet. A booking starts at 10:10. All the rooms are free from 12:00.');
  });

  test('a booking ending exactly now is over; one starting now is in use', () => {
    assert.equal(roomsToday(three([b('09:00', '10:00')]), at('10:00')).status, 'free');
    assert.equal(roomsToday(three([b('10:00', '11:00')]), at('10:00')).status, 'wait');
  });

  test('booked all day, or past midnight: test another day', () => {
    const r = roomsToday(three([{ start: at('00:00'), end: at('02:00', '2026-12-19') }]), at('10:00'));
    assert.equal(r.status, 'none');
    assert.match(r.headline, /The Lounge is in use\. There's no gap left today/);
    assert.equal(r.rooms[0].text, 'In use until the end of the day');
  });

  test('a calendar that cannot be read is never called free', () => {
    const r = roomsToday(three(null), at('10:00'));
    assert.equal(r.status, 'unknown');
    assert.match(r.headline, /can't see the bookings for the Lounge/);
    assert.equal(r.rooms[0].text, "Can't check right now");
    assert.equal(roomsToday([], at('10:00')).status, 'unknown');
  });

  test('times are London, and the day is 23 or 25 hours when the clocks change', () => {
    const june = roomsToday([{ name: 'Lounge', busy: [{ start: at('11:00', '2026-06-18'), end: at('12:00', '2026-06-18') }] }], at('10:00', '2026-06-18'));
    assert.equal(june.headline, 'All the rooms are free until 12:00.');
    const hours = (d: string) => { const w = londonDayWindow(at('12:00', d)); return (w.end.getTime() - w.start.getTime()) / 3_600_000; };
    assert.deepEqual([hours('2026-03-29'), hours('2026-06-18'), hours('2026-10-25')], [23, 24, 25]);
  });
});
