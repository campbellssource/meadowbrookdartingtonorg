// Fire alarm test emails. Templates in code, like the booking ones (`06-emails`),
// sent through the same Brevo transport. Failures to send go to it@ via
// `alertEmail`, as for bookings.
//
// None of these ever contains the panel code.

import type { Email } from '../booking/email.ts';
import type { FireTest } from './log.ts';
import { CHECKS, londonReadable } from './log.ts';
import { LINK_MINUTES } from './auth.ts';

const SENDER = { name: 'Meadowbrook Dartington', email: 'bookings@meadowbrookdartington.org' };
export const HS_EMAIL = 'healthandsafety@meadowbrookdartington.org';

const esc = (s: string): string => s
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const wrap = (title: string, bodyHtml: string): string => `<!doctype html>
<html><body style="margin:0;padding:24px;background:#FBF0DF;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#28201A;">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:28px;">
<h1 style="margin:0 0 18px;font-size:22px;line-height:1.25;">${esc(title)}</h1>
${bodyHtml}
<p style="margin:28px 0 0;padding-top:18px;border-top:1px solid #F4E4CB;font-size:13px;color:#8B7C6E;">
Meadowbrook, Shinners Bridge, Dartington, TQ9 6JD</p>
</div></body></html>`;

const pre = (text: string): string =>
  `<pre style="font-family:inherit;white-space:pre-wrap;margin:0;font-size:15px;line-height:1.55;">${esc(text)}</pre>`;

/** The whole entry, as the logbook would show it. */
export function entryLines(t: FireTest): string[] {
  return [
    `When: ${londonReadable(t.at)}`,
    `Call point: ${t.callPointNo} – ${t.callPointLocation}`,
    `Outcome: ${t.outcome}`,
    `Tested by: ${t.name} (${t.organisation}) <${t.email}>, signed in by ${t.via === 'google' ? 'Google' : 'email link'}`,
    '',
    ...CHECKS.map(({ key, label }) => `${label} ${t.checks[key] ? 'Yes' : 'No'}`),
    '',
    `Faults: ${t.faults || '—'}`,
    `Action taken: ${t.actionTaken || '—'}`,
    `Test ID: ${t.id}`,
  ];
}

export function faultEmail(t: FireTest, to: string): Email {
  const text = [
    `A fire alarm test has reported a problem. Please follow it up.`, '',
    ...entryLines(t),
  ].join('\n');
  return {
    to, sender: SENDER, replyTo: t.email,
    subject: `[Fire alarm] ${t.outcome === 'Fail' ? 'Test FAILED' : 'Fault reported'} — call point ${t.callPointNo}, ${londonReadable(t.at)}`,
    html: wrap('Fire alarm test: problem reported', pre(text)),
    text,
  };
}

export function overdueEmail(to: string, daysSince: number, lastTest: FireTest | null, pageUrl: string): Email {
  const text = [
    `No weekly fire alarm test has been logged for ${daysSince} days.`, '',
    lastTest
      ? `Last test: ${londonReadable(lastTest.at)}, call point ${lastTest.callPointNo} – ${lastTest.callPointLocation} (${lastTest.outcome}).`
      : 'No test has been logged since the online log started.',
    '',
    'Tests are due every Friday. Record one at:', pageUrl, '',
    'This reminder repeats every 7 days until a test is logged.',
  ].join('\n');
  return {
    to, sender: SENDER, replyTo: HS_EMAIL,
    subject: `[Fire alarm] Weekly test overdue — ${daysSince} days since the last one`,
    html: wrap('Fire alarm test overdue', pre(text)),
    text,
  };
}

export function linkEmail(to: string, url: string): Email {
  const text = [
    'Here is your link to record the weekly fire alarm test at Meadowbrook.', '',
    url, '',
    `It works once, for the next ${LINK_MINUTES} minutes. After that you stay signed in on this device for 30 days.`, '',
    `If you did not ask for this, you can ignore it.`,
  ].join('\n');
  return {
    to, sender: SENDER, replyTo: HS_EMAIL,
    subject: 'Your link: Meadowbrook fire alarm test',
    html: wrap('Fire alarm test sign-in', `
      <p style="margin:0 0 18px;">Here is your link to record the weekly fire alarm test at Meadowbrook.</p>
      <p style="margin:0 0 18px;"><a href="${esc(url)}" style="display:inline-block;background:#74A953;color:#fff;text-decoration:none;padding:13px 22px;border-radius:999px;font-weight:600;">Open the fire alarm test</a></p>
      <p style="margin:0 0 12px;font-size:14px;color:#5B4E42;">It works once, for the next ${LINK_MINUTES} minutes. After that you stay signed in on this device for 30 days.</p>
      <p style="margin:0;font-size:14px;color:#5B4E42;">If you did not ask for this, you can ignore it.</p>`),
    text,
  };
}
