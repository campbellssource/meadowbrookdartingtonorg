import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toRoomConfig } from '../src/lib/booking/config.ts';
import { londonToInstant } from '../src/lib/booking/time.ts';
import type { Interval } from '../src/lib/booking/time.ts';
import {
  addDays, buildWeek, clock, mondayOf, pickableDays, resolveDay, resolveWeek, weekWindow,
} from '../src/lib/booking/week-view.ts';

const room = (bufferMins: number, extra = {}) =>
  toRoomConfig('test-room', { calendarId: 'test', shortName: 'Studio', bufferMins, ...extra })!;
const at = (date: string, time: string) => londonToInstant(date, time);
const block = (date: string, from: string, to: string, endDate = date): Interval =>
  ({ start: at(date, from), end: at(endDate, to) });

/** One room's day, in a week that has not started yet unless `now` says otherwise. */
function day(date: string, busy: Interval[] | null, r = room(30), now = at(addDays(mondayOf(date), -2), '09:00')) {
  const start = mondayOf(date);
  const view = buildWeek([{ room: r, busy }], { start, end: addDays(start, 6) }, now)
    .find((d) => d.date === date)!;
  return { ...view, room: view.rooms[0] };
}

describe('choosing the week', () => {
  const now = at('2026-12-22', '10:00'); // a Tuesday

  test('weeks start on Monday, including when today is a Sunday', () => {
    assert.equal(mondayOf('2026-12-21'), '2026-12-21');
    assert.equal(mondayOf('2026-12-27'), '2026-12-21');
    assert.equal(mondayOf('2027-01-01'), '2026-12-28');
  });

  test('no date, or not a real date, gives this week', () => {
    for (const bad of [null, '', 'soon', '2026-02-31', '2027-13-01', '2027-1-4', '<script>']) {
      assert.equal(resolveWeek(bad, now, 180).start, '2026-12-21', String(bad));
    }
  });

  test('any day selects its week, with links either side', () => {
    const w = resolveWeek('2027-01-06', now, 180);
    assert.deepEqual([w.start, w.end, w.prev, w.next], ['2027-01-04', '2027-01-10', '2026-12-28', '2027-01-11']);
    assert.equal(w.isThisWeek, false);
  });

  test('cannot page before this week or past the booking horizon', () => {
    const early = resolveWeek('2020-01-01', now, 180);
    assert.deepEqual([early.start, early.prev, early.isThisWeek], ['2026-12-21', null, true]);
    const late = resolveWeek('2099-01-01', now, 180);
    // 180 days on from 22 December is 20 June 2027.
    assert.deepEqual([late.start, late.next], ['2027-06-14', null]);
  });

  test('a chosen day must be one the picker offers', () => {
    assert.deepEqual(pickableDays(now, 180), { min: '2026-12-22', max: '2027-06-20' });
    for (const ok of ['2026-12-22', '2027-03-10', '2027-06-20']) assert.equal(resolveDay(ok, now, 180), ok);
    for (const bad of [null, '', 'soon', '2027-02-30', '2026-12-21', '2027-06-21']) {
      assert.equal(resolveDay(bad, now, 180), null, String(bad));
    }
  });

  test('"this week" follows London, not UTC', () => {
    // 23:30 UTC on Sunday 5 July is already Monday 6 July in London.
    assert.equal(resolveWeek(null, new Date('2026-07-05T23:30:00Z'), 180).start, '2026-07-06');
  });

  test('labels only repeat the month and year when they change', () => {
    assert.equal(resolveWeek('2027-01-04', now, 180).label, '4 to 10 January 2027');
    assert.equal(resolveWeek('2027-02-22', now, 180).label, '22 to 28 February 2027');
    assert.equal(resolveWeek('2027-03-29', now, 180).label, '29 March to 4 April 2027');
    assert.equal(resolveWeek('2026-12-28', now, 180).label, '28 December 2026 to 3 January 2027');
  });

  test('the window is London midnight to midnight across both clock changes', () => {
    const hours = (start: string) => {
      const w = weekWindow({ start });
      return (w.end.getTime() - w.start.getTime()) / 3_600_000;
    };
    assert.equal(hours('2027-03-22'), 167); // forward on Sunday 28 March
    assert.equal(hours('2026-10-19'), 169); // back on Sunday 25 October
    assert.equal(weekWindow({ start: '2026-10-19' }).start.toISOString(), '2026-10-18T23:00:00.000Z');
  });
});

describe('a room on a day', () => {
  test('an unreadable calendar is unknown, never free', () => {
    const { room: r } = day('2027-01-06', null);
    assert.equal(r.status, 'unknown');
    assert.deepEqual([r.inUse, r.bookable, r.bar], [[], [], []]);
    assert.doesNotMatch(r.note, /free/i);
  });

  test('one unreadable calendar does not hide the others', () => {
    const [d] = buildWeek(
      [{ room: room(30), busy: null }, { room: room(0), busy: [] }],
      { start: '2027-01-04', end: '2027-01-10' }, at('2027-01-02', '09:00'),
    );
    assert.deepEqual(d.rooms.map((r) => r.status), ['unknown', 'known']);
  });

  test('nothing booked is free all day', () => {
    const { room: r } = day('2027-01-06', []);
    assert.deepEqual([r.inUse, r.bookable, r.bar, r.note], [[], ['all day'], [], '']);
  });

  test('in-use times are the real ones; set-up time either side is a gap, not free', () => {
    const { room: r } = day('2027-01-06', [block('2027-01-06', '14:00', '15:00')]);
    assert.deepEqual(r.inUse, ['2pm to 3pm']);
    assert.deepEqual(r.bookable, ['8am to 1.30pm', '3.30pm to 11pm']);
    assert.deepEqual(r.bar.map((b) => b.kind), ['busy', 'gap', 'gap']);
    // Half an hour of a fifteen-hour day.
    for (const g of r.bar.slice(1)) assert.ok(Math.abs(g.width - 100 / 30) < 1e-9);
  });

  test('no buffer means the room is bookable right up to a booking', () => {
    const { room: r } = day('2027-01-06', [block('2027-01-06', '14:00', '15:00')], room(0));
    assert.deepEqual(r.bookable, ['8am to 2pm', '3pm to 11pm']);
    assert.deepEqual(r.bar.map((b) => b.kind), ['busy']);
  });

  test('a gap too short to hire is not offered', () => {
    // Ninety minutes between bookings leaves thirty after both buffers.
    const { room: r } = day('2027-01-06', [
      block('2027-01-06', '08:00', '12:00'), block('2027-01-06', '13:30', '23:00'),
    ]);
    assert.deepEqual(r.bookable, []);
    assert.equal(r.note, 'No time left to book');
    assert.deepEqual(r.bar.map((b) => b.kind), ['busy', 'busy', 'gap']);
  });

  test('back-to-back bookings read as one', () => {
    const { room: r } = day('2027-01-06', [
      block('2027-01-06', '11:00', '12:00'), block('2027-01-06', '10:00', '11:00'),
    ], room(0));
    assert.deepEqual(r.inUse, ['10am to noon']);
  });

  test('an all-day block, and one running past midnight', () => {
    const all = day('2027-01-06', [block('2027-01-06', '00:00', '00:00', '2027-01-07')]);
    assert.deepEqual([all.room.inUse, all.room.bookable, all.room.note], [['all day'], [], '']);
    const late = [block('2027-01-06', '20:00', '01:00', '2027-01-07')];
    assert.deepEqual(day('2027-01-06', late).room.inUse, ['8pm to midnight']);
    assert.deepEqual(day('2027-01-07', late).room.inUse, ['midnight to 1am']);
    // Outside opening hours, so it takes nothing off the bar.
    assert.deepEqual(day('2027-01-07', late).room.bar, []);
  });

  test('filling opening hours is not "all day", and hides nothing else', () => {
    const { room: r } = day('2027-01-06', [
      block('2027-01-06', '00:00', '01:00'), block('2027-01-06', '08:00', '23:00'),
    ]);
    assert.deepEqual([r.inUse, r.bookable, r.note], [['midnight to 1am', '8am to 11pm'], [], '']);
  });

  test('today only offers what is left, but still shows the whole day', () => {
    const now = at('2027-01-06', '15:30');
    const d = day('2027-01-06', [block('2027-01-06', '10:00', '11:00')], room(0), now);
    assert.equal(d.isToday, true);
    assert.deepEqual(d.room.inUse, ['10am to 11am']);
    assert.deepEqual(d.room.bookable, ['3.45pm to 11pm']);
    assert.equal(d.room.nowAt, 50);
    assert.deepEqual(d.room.bar.map((b) => b.kind), ['busy']);
    assert.equal(day('2027-01-06', [], room(0), at('2027-01-06', '22:30')).room.note, 'No more time to book today');
  });

  test('days gone are past and offer nothing', () => {
    const d = day('2027-01-05', [], room(0), at('2027-01-06', '12:00'));
    assert.deepEqual([d.isPast, d.isToday, d.room.bookable, d.room.note], [true, false, [], 'Was not in use']);
  });

  test('beyond the booking horizon is not called free', () => {
    const { room: r } = day('2027-01-08', [], room(0, { maxAdvanceDays: 3 }), at('2027-01-04', '09:00'));
    assert.deepEqual([r.bookable, r.note], [[], 'Not open for booking yet']);
    // Nor drawn as free: the whole bar is hatched.
    assert.deepEqual(r.bar, [{ kind: 'gap', left: 0, width: 100 }]);
  });

  test('wall-clock times hold on both clock-change Sundays', () => {
    for (const date of ['2027-03-28', '2026-10-25']) {
      const { room: r } = day(date, [block(date, '09:00', '10:30')]);
      assert.deepEqual(r.inUse, ['9am to 10.30am'], date);
      assert.deepEqual(r.bookable, ['11am to 11pm'], date);
    }
  });
});

test('clock', () => {
  assert.deepEqual(['00:00', '00:15', '08:00', '12:00', '12:30', '17:05', '23:00'].map(clock),
    ['midnight', '12.15am', '8am', 'noon', '12.30pm', '5.05pm', '11pm']);
});

describe('the public page', () => {
  const page = readFileSync('src/pages/room-availability.astro', 'utf8');

  test('reads free/busy only, never events or bookings', () => {
    assert.match(page, /fetchBusy\(/);
    assert.doesNotMatch(page, /listEvents|getEvent|lookupEvent|fetchBusyExcluding|booking\/store/);
  });

  test('is rendered per request, not baked in at build time', () => {
    assert.match(page, /export const prerender = false/);
  });
});
