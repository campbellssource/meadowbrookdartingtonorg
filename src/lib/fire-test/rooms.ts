// "Rooms today" on the signed-in page: when the hire rooms are in use for the
// rest of today, so a tester can pick a time that disturbs nobody.
//
// Free/busy only, from the same calendars and reads as the booking system
// (`lib/booking/calendar.ts`): no names or event details are ever fetched. It
// knows nothing about Things Happen Here or Pizza Logica, which have no calendar
// here. A calendar that cannot be read is said to be unknown, never free.

import { mergeIntervals, instantToLocalDate, instantToLocalTime, londonToInstant, MINUTE } from '../booking/time.ts';
import type { Interval } from '../booking/time.ts';

/** `busy: null` if that calendar could not be read. */
export interface RoomBusy { name: string; busy: Interval[] | null }

export interface RoomsToday {
  status: 'free' | 'wait' | 'none' | 'unknown';
  /** The answer first: is now a good time, and if not, when. */
  headline: string;
  rooms: { name: string; text: string; inUse: boolean }[];
  /** London time this was worked out: the page does not update itself. */
  checkedAt: string;
}

/** Shorter than this between bookings is not worth starting a test in. */
export const TEST_GAP_MINS = 15;

const list = (names: string[]): string =>
  (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** From London midnight to the next one. */
export function londonDayWindow(now: Date): { start: Date; end: Date } {
  const start = londonToInstant(instantToLocalDate(now), '00:00');
  // 36 hours on is always tomorrow, even on the 23- and 25-hour days.
  const end = londonToInstant(instantToLocalDate(new Date(start.getTime() + 36 * 60 * MINUTE)), '00:00');
  return { start, end };
}

export function roomsToday(rooms: RoomBusy[], now: Date): RoomsToday {
  const { end: midnight } = londonDayWindow(now);
  /** What is left of today: bookings that have finished are no use to anyone. */
  const rest = (busy: Interval[]): Interval[] => mergeIntervals(busy)
    .filter((b) => b.end > now && b.start < midnight)
    .map((b) => ({ start: b.start, end: b.end < midnight ? b.end : midnight }));
  const until = (d: Date): string => (d >= midnight ? 'the end of the day' : instantToLocalTime(d));

  const lines = rooms.map(({ name, busy }) => {
    if (!busy) return { name, inUse: false, text: "Can't check right now" };
    const blocks = rest(busy);
    if (blocks.length === 0) return { name, inUse: false, text: 'Free for the rest of today' };
    const inUse = blocks[0].start <= now;
    const parts = blocks.map((b) => (b.start <= now
      ? `In use until ${until(b.end)}`
      : `${instantToLocalTime(b.start)} to ${until(b.end)}`));
    return { name, inUse, text: inUse ? parts.join(', then ') : `In use ${parts.join(', then ')}` };
  });
  const base = { rooms: lines, checkedAt: instantToLocalTime(now) };

  const unread = rooms.filter((r) => !r.busy).map((r) => r.name);
  if (rooms.length === 0 || unread.length) {
    return { ...base, status: 'unknown', headline: unread.length
      ? `We can't see the bookings for the ${list(unread)} right now, so check before you test.`
      : "We can't see the room bookings right now, so check before you test." };
  }

  const all = mergeIntervals(rooms.flatMap((r) => rest(r.busy!)));
  // Every stretch from now to midnight when all the rooms are free.
  const gaps: Interval[] = [];
  let from = now;
  for (const b of all) {
    if (b.start > from) gaps.push({ start: from, end: b.start });
    if (b.end > from) from = b.end;
  }
  if (from < midnight) gaps.push({ start: from, end: midnight });
  const next = gaps.find((g) => g.end.getTime() - g.start.getTime() >= TEST_GAP_MINS * MINUTE);

  if (next && next.start.getTime() === now.getTime()) {
    return { ...base, status: 'free', headline: next.end >= midnight
      ? 'All the rooms are free for the rest of today.' : `All the rooms are free until ${until(next.end)}.` };
  }
  const inUse = lines.filter((l) => l.inUse).map((l) => l.name);
  const why = inUse.length
    ? `The ${list(inUse)} ${inUse.length === 1 ? 'is' : 'are'} in use.`
    : `A booking starts at ${instantToLocalTime(all[0]?.start ?? midnight)}.`;
  if (!next) return { ...base, status: 'none', headline: `${why} There's no gap left today: please test another day.` };
  return { ...base, status: 'wait', headline:
    `Not yet. ${why} All the rooms are free from ${instantToLocalTime(next.start)}${next.end >= midnight ? '' : ` to ${until(next.end)}`}.` };
}
