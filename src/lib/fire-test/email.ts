// Fire alarm test emails. Templates in code, like the booking ones (`06-emails`),
// sent through the same Brevo transport. Failures to send go to it@ via
// `alertEmail`, as for bookings.
//
// None of these ever contains the panel code.

import type { Email } from '../booking/email.ts';
import type { CallPoint, FireTest } from './log.ts';
import { CHECKS, londonReadable, londonShortDay } from './log.ts';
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

/** The tester, as the first thing a reader sees. */
const testerHtml = (t: FireTest): string =>
  `<p style="margin:0 0 16px;font-size:18px;line-height:1.4;">Tested by <strong>${esc(t.name)}</strong>, ${esc(t.organisation)}<br />`
  + `<span style="font-size:14px;color:#5B4E42;">${esc(t.email)}</span></p>`;

export function faultEmail(t: FireTest, to: string): Email {
  const intro = 'A fire alarm test has reported a problem. Please follow it up.';
  const text = [intro, '', ...entryLines(t)].join('\n');
  return {
    to, sender: SENDER, replyTo: t.email,
    subject: `[Fire alarm] ${t.outcome === 'Fail' ? 'Test FAILED' : 'Fault reported'} — call point ${t.callPointNo}, ${t.name}, ${londonReadable(t.at)}`,
    html: wrap('Fire alarm test: problem reported',
      `<p style="margin:0 0 16px;">${esc(intro)}</p>${testerHtml(t)}${pre(entryLines(t).join('\n'))}`),
    text,
  };
}

/** One line per test for the reminder: who first, then where, when and how it went. */
export function recentLine(t: FireTest): string {
  return `${t.name} (${t.organisation}) — call point ${t.callPointNo} – ${t.callPointLocation}, ${londonReadable(t.at)}: ${t.outcome}`;
}

const recentHtml = (tests: FireTest[]): string => `<table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 18px;font-size:15px;">${
  tests.map((t) => `<tr><td style="padding:10px 0;border-top:1px solid #F4E4CB;">
<strong style="font-size:16px;">${esc(t.name)}</strong>, ${esc(t.organisation)}
<span style="float:right;font-weight:600;color:${t.outcome === 'Pass' ? '#4E7A35' : '#B3261E'};">${t.outcome}</span><br />
<span style="color:#5B4E42;">Call point ${esc(t.callPointNo)} – ${esc(t.callPointLocation)} · ${esc(londonReadable(t.at))}</span></td></tr>`).join('')
}</table>`;

/** `recent`: newest first, up to five. The first is the last test. */
export function overdueEmail(to: string, daysSince: number, recent: FireTest[], pageUrl: string): Email {
  const lead = `No weekly fire alarm test has been logged for ${daysSince} days.`;
  const outro = ['Tests are due every Friday. Record one at:', pageUrl, '', 'This reminder repeats every 7 days until a test is logged.'];
  const text = [
    lead, '',
    ...(recent.length
      ? [`The last ${recent.length === 1 ? 'test' : `${recent.length} tests`}:`, ...recent.map((t) => `- ${recentLine(t)}`)]
      : ['No test has been logged since the online log started.']),
    '', ...outro,
  ].join('\n');
  return {
    to, sender: SENDER, replyTo: HS_EMAIL,
    subject: `[Fire alarm] Weekly test overdue — ${daysSince} days since the last one`,
    html: wrap('Fire alarm test overdue', `
      <p style="margin:0 0 18px;">${esc(lead)}</p>
      ${recent.length
        ? `<p style="margin:0 0 6px;font-weight:600;">The last ${recent.length === 1 ? 'test' : `${recent.length} tests`}</p>${recentHtml(recent)}`
        : '<p style="margin:0 0 18px;">No test has been logged since the online log started.</p>'}
      <p style="margin:0 0 18px;"><a href="${esc(pageUrl)}" style="display:inline-block;background:#74A953;color:#fff;text-decoration:none;padding:13px 22px;border-radius:999px;font-weight:600;">Record a test</a></p>
      <p style="margin:0;font-size:14px;color:#5B4E42;">Tests are due every Friday. This reminder repeats every 7 days until a test is logged.</p>`),
    text,
  };
}

/**
 * The Thursday "your turn" reminder to someone on the Rota tab. `fallback`:
 * nobody is on the rota for this call point, so it goes to the H&S address and
 * says so.
 */
export function rotaReminderEmail(input: {
  to: string; name: string; callPoint: CallPoint; friday: Date; lastTested: Date | null;
  pageUrl: string; fallback?: boolean;
}): Email {
  const { to, name, callPoint: cp, friday, lastTested, pageUrl, fallback } = input;
  const day = londonShortDay(friday);
  const where = `call point ${cp.no} – ${cp.location}`;
  const greeting = name ? `Hi ${name.split(/\s+/)[0]},` : 'Hi,';
  const lead = fallback
    ? `Tomorrow's weekly fire alarm test (${day}) is ${where}, and nobody is on the Rota tab for it. Please arrange for someone to test it.`
    : `Tomorrow's weekly fire alarm test (${day}) is ${where}, and you're on the rota for it.`;
  const facts = [
    lastTested ? `Last tested: ${londonReadable(lastTested)}.` : 'It has not been tested since the online log started.',
    ...(cp.area && cp.area !== 'DRA' ? [`It's in ${cp.area}'s area: let them know before you test.`] : []),
    'Tell anyone in the building that a test is about to happen.',
  ];
  const outro = fallback
    ? 'Add people to the Rota tab of the Fire alarm test log to have them reminded instead.'
    : "You're getting this because you're on the Rota tab of the Fire alarm test log for this call point. If you can't do it, please ask someone else to.";
  const text = [greeting, '', lead, '', ...facts, '', 'Steps, the video and the panel code are on the page once you sign in:', pageUrl, '', outro].join('\n');
  return {
    to, sender: SENDER, replyTo: HS_EMAIL,
    subject: fallback
      ? `[Fire alarm] Nobody on the rota for tomorrow's test — call point ${cp.no}, ${day}`
      : `[Fire alarm] Your turn tomorrow (${day}): call point ${cp.no} – ${cp.location}`,
    html: wrap(fallback ? "Tomorrow's fire alarm test needs someone" : "It's your turn to test the fire alarm", `
      <p style="margin:0 0 12px;">${esc(greeting)}</p>
      <p style="margin:0 0 16px;">${esc(lead)}</p>
      <p style="margin:0 0 16px;font-size:20px;font-weight:700;line-height:1.3;">Call point ${esc(cp.no)} – ${esc(cp.location)}<br />
      <span style="font-size:15px;font-weight:400;color:#5B4E42;">${esc(day)}</span></p>
      <ul style="margin:0 0 18px;padding-left:20px;line-height:1.55;">${facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
      <p style="margin:0 0 18px;"><a href="${esc(pageUrl)}" style="display:inline-block;background:#74A953;color:#fff;text-decoration:none;padding:13px 22px;border-radius:999px;font-weight:600;">Open the fire alarm test</a></p>
      <p style="margin:0;font-size:14px;color:#5B4E42;">${esc(outro)}</p>`),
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
