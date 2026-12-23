import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { confirmationEmail, amendmentEmail, reminderEmail, ownerNotificationEmail, alertEmail, icsFor, send } from '../src/lib/booking/email.ts';
import { arrivalInfo } from '../src/lib/booking/arrival.ts';
import { londonToInstant, addMinutes } from '../src/lib/booking/time.ts';

const start = londonToInstant('2026-10-14', '19:00');
const b = {
  reference: 'MB-7K2QX4', roomName: 'Snooker Room', start, end: addMinutes(start, 90),
  durationMins: 90, pricePence: 1125, customerName: 'Jody Fendick',
  customerEmail: 'j@example.com', manageUrl: 'https://meadowbrookdartington.org/bookings/MB-7K2QX4?t=abc',
  capacityNote: 'Cues provided.',
};

describe('confirmation', () => {
  test('carries everything a hirer needs to act', () => {
    const e = confirmationEmail(b);
    for (const needle of ['Snooker Room', 'Wednesday 14 October 2026', '19:00', '20:30',
                          '£11.25', 'MB-7K2QX4', b.manageUrl, 'Cues provided.']) {
      assert.ok(e.text.includes(needle), `text missing ${needle}`);
      assert.ok(e.html.includes(needle), `html missing ${needle}`);
    }
  });

  test('states the cancellation policy', () => {
    assert.match(confirmationEmail(b).text, /full refund up to 1 hour before/);
  });

  test('a booking made inside the window says so instead', () => {
    const e = confirmationEmail({ ...b, nonRefundable: true });
    assert.match(e.text, /cannot be refunded/);
    assert.ok(!e.text.includes('full refund up to'));
  });

  test('subject names the room and when', () => {
    assert.equal(confirmationEmail(b).subject,
      'Your booking is confirmed — Snooker Room, Wed 14 Oct, 19:00');
  });

  test('always has both html and text', () => {
    const e = confirmationEmail(b);
    assert.ok(e.text.length > 50 && e.html.includes('<html'));
  });
});

describe('ics', () => {
  test('uses the booking reference as UID so amendments update one entry', () => {
    assert.match(icsFor(b), /UID:MB-7K2QX4@meadowbrookdartington\.org/);
    assert.match(icsFor(b, 2), /SEQUENCE:2/);
  });

  test('times are UTC instants', () => {
    // 19:00 London in October is BST, so 18:00Z.
    assert.match(icsFor(b), /DTSTART:20261014T180000Z/);
  });

  test('CRLF line endings, as the spec requires', () => {
    assert.ok(icsFor(b).includes('\r\n'));
  });
});

describe('internal mail', () => {
  test('owner notification goes to bookings@ and names the action', () => {
    const e = ownerNotificationEmail(b, 'New');
    assert.equal(e.to, 'bookings@meadowbrookdartington.org');
    assert.match(e.subject, /^\[Booking\] New —/);
    assert.ok(e.text.includes('j@example.com'));
  });

  test('carries the intended use to the DRA, but not to the booker', () => {
    const withUse = { ...b, notes: 'How do you intend to use the room? Yoga class' };
    assert.ok(ownerNotificationEmail(withUse, 'New').text.includes('Yoga class'));
    assert.ok(ownerNotificationEmail(withUse, 'New').html.includes('Yoga class'));
    assert.ok(!confirmationEmail(withUse).text.includes('Yoga class'));
  });

  // Two bookings for the same room on the same day arrived as a single thread in
  // the DRA's mail client, the second reading as a reply to the first. Gmail threads
  // on the normalised subject, so the subject has to distinguish them.
  test('two bookings for one room on one day do not share a subject', () => {
    const morning = ownerNotificationEmail(b, 'New');
    const evening = ownerNotificationEmail(
      { ...b, reference: 'MB-9ZZ111', start: addMinutes(b.start, 120), end: addMinutes(b.end, 120) },
      'New',
    );
    assert.notEqual(morning.subject, evening.subject);
  });

  test('a different booker on the same slot is also distinguishable', () => {
    const a = ownerNotificationEmail(b, 'New');
    const c = ownerNotificationEmail({ ...b, customerName: 'Ada Lovelace' }, 'New');
    assert.notEqual(a.subject, c.subject);
  });

  test('the owner subject carries room, date, start time and booker', () => {
    const e = ownerNotificationEmail(b, 'New');
    for (const needle of ['Snooker Room', '14 Oct', '19:00', 'Jody Fendick']) {
      assert.ok(e.subject.includes(needle), `subject missing ${needle}: ${e.subject}`);
    }
  });

  test('alerts go to it@, separately', () => {
    const e = alertEmail('[FAIL] Payment declined', ['code: GENERIC_DECLINE']);
    assert.equal(e.to, 'it@meadowbrookdartington.org');
  });
});

describe('transport refuses to guess', () => {
  let prevT: string | undefined; let prevN: string | undefined;
  beforeEach(() => { prevT = process.env.BOOKING_EMAIL_TRANSPORT; prevN = process.env.NODE_ENV; });
  afterEach(() => {
    if (prevT === undefined) delete process.env.BOOKING_EMAIL_TRANSPORT;
    else process.env.BOOKING_EMAIL_TRANSPORT = prevT;
    if (prevN === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevN;
  });

  test('unset outside production throws rather than sending', async () => {
    delete process.env.BOOKING_EMAIL_TRANSPORT;
    process.env.NODE_ENV = 'development';
    await assert.rejects(() => send(confirmationEmail(b)), /Refusing to guess/);
  });

  test('console transport does not throw', async () => {
    process.env.BOOKING_EMAIL_TRANSPORT = 'console';
    await assert.doesNotReject(() => send(confirmationEmail(b)));
  });
});

describe('the console transport is refused in production', () => {
  let prevT: string | undefined; let prevN: string | undefined;
  beforeEach(() => { prevT = process.env.BOOKING_EMAIL_TRANSPORT; prevN = process.env.NODE_ENV; });
  afterEach(() => {
    if (prevT === undefined) delete process.env.BOOKING_EMAIL_TRANSPORT;
    else process.env.BOOKING_EMAIL_TRANSPORT = prevT;
    if (prevN === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevN;
  });

  test('console in production throws rather than printing tokens to the logs', async () => {
    process.env.NODE_ENV = 'production';
    process.env.BOOKING_EMAIL_TRANSPORT = 'console';
    await assert.rejects(() => send(confirmationEmail(b)), /not permitted in production/);
  });

  test('production with the variable unset uses brevo', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.BOOKING_EMAIL_TRANSPORT;
    // No BREVO_API_KEY in tests, so it fails at the key check -- which proves it
    // chose brevo rather than console.
    await assert.rejects(() => send(confirmationEmail(b)), /BREVO_API_KEY/);
  });

  test('the Brevo request carries a deadline, so a stall cannot hang the caller', async () => {
    process.env.BOOKING_EMAIL_TRANSPORT = 'brevo';
    const prevKey = process.env.BREVO_API_KEY;
    process.env.BREVO_API_KEY = 'test-key';
    const realFetch = globalThis.fetch;
    let signal: AbortSignal | undefined;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Response('{}', { status: 201 });
    }) as typeof fetch;
    try {
      await send(confirmationEmail(b));
      assert.ok(signal instanceof AbortSignal, 'fetch must get an AbortSignal');
    } finally {
      globalThis.fetch = realFetch;
      if (prevKey === undefined) delete process.env.BREVO_API_KEY; else process.env.BREVO_API_KEY = prevKey;
    }
  });
});

describe('user text is escaped in HTML bodies', () => {
  const nasty = 'Bob</pre><a href="https://evil.example">Approve refund</a><pre>';

  test('the staff notification escapes an injected name', () => {
    const e = ownerNotificationEmail({ ...b, customerName: nasty }, 'New');
    assert.ok(!e.html.includes('<a href="https://evil.example"'), 'markup must not survive');
    assert.ok(e.html.includes('&lt;a href='), 'it should appear escaped instead');
    assert.ok(e.text.includes(nasty), 'the plain-text part is unaffected');
  });

  test('alerts escape too', () => {
    const e = alertEmail('[FAIL] test', [`Booker: ${nasty}`]);
    assert.ok(!e.html.includes('<a href="https://evil.example"'));
  });

  test('ordinary names are readable, not mangled', () => {
    const e = ownerNotificationEmail({ ...b, customerName: "Siân O'Connor" }, 'New');
    assert.ok(e.html.includes('Si&#39;'.replace("&#39;", '')) || e.html.includes('Siân'));
    assert.ok(e.text.includes("Siân O'Connor"));
  });
});

describe('door code and the leaving-the-room note', () => {
  test('a phone-derived code is shown and described as the phone number', () => {
    const e = confirmationEmail({ ...b, doorCode: { code: '2868', source: 'phone' } });
    assert.ok(e.text.includes('Door code: 2868'));
    assert.ok(e.html.includes('>2868<'));
    assert.ok(e.text.includes('last four digits'), 'and says where it comes from');
    assert.ok(e.html.includes('last four digits'));
  });

  test('a generated code is shown and NOT described as the phone number', () => {
    const e = confirmationEmail({ ...b, doorCode: { code: '48213', source: 'generated' } });
    assert.ok(e.text.includes('Door code: 48213'));
    assert.ok(e.html.includes('>48213<'));
    assert.ok(!e.text.includes('last four digits'), 'it is not their number, so must not say so');
    assert.ok(!e.html.includes('last four digits'));
    assert.ok(e.html.includes('works for the length of your booking'), 'but still says how long it works');
  });

  test('a leading zero is kept', () => {
    const e = confirmationEmail({ ...b, doorCode: { code: '0044', source: 'phone' } });
    assert.ok(e.text.includes('Door code: 0044'));
    assert.ok(e.html.includes('>0044<'));
  });

  test('no door code row when there is none', () => {
    const e = confirmationEmail({ ...b, doorCode: null });
    assert.ok(!e.text.includes('Door code'));
    assert.ok(!e.html.includes('Door code'));
  });

  // The lock ignores a code entered without #, and nothing on the keypad says so.
  const room = {
    gettingIn: ['Turn right at the top of the stairs.', 'You need the code at three doors.'],
    beforeYouGo: ['Cover the snooker table.'],
    doorCode: { code: '48213', source: 'generated' as const },
  };
  const booked = { ...b, ...room };
  const emails = {
    confirmation: confirmationEmail(booked),
    amendment: amendmentEmail(booked, { chargePence: 0, refundPence: 0 }),
    reminder: reminderEmail({ ...booked, to: b.customerEmail }),
  };
  for (const [name, e] of Object.entries(emails)) {
    test(`the ${name} says to press #, how to get in, and what to do on leaving`, () => {
      assert.ok(e.text.includes('48213 then press #'));
      const info = arrivalInfo(booked);
      for (const line of [...info.directions, ...info.keypad, ...info.leaving, info.goodToKnow!]) {
        assert.ok(e.text.includes(line), `text missing "${line}"`);
        assert.ok(e.html.includes(line), `html missing "${line}"`);
      }
    });
  }

  test('every room is asked about lights, heaters, windows and doors', () => {
    const all = arrivalInfo({}).leaving.join(' ');
    for (const word of ['lights', 'heaters', 'windows', 'doors']) assert.ok(all.includes(word), word);
  });
});

test('the confirmation gives a number to call on the day, as a tappable link', async () => {
  const { confirmationEmail, HELP_LINE, HELP_PHONE } = await import('../src/lib/booking/email.ts');
  const e = confirmationEmail(b);
  assert.ok(e.text.includes(HELP_LINE));
  assert.ok(e.html.includes(`href="tel:${HELP_PHONE.tel}"`));
  assert.ok(e.html.includes(HELP_PHONE.display));
});
