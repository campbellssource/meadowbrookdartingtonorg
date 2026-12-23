// The public "Room availability" page (`/room-availability`), as data.
//
// Pure, like `availability.ts`: busy blocks and the time are passed in. It only
// ever sees free/busy intervals, so there is nothing personal here to leak.
//
// Two different questions are answered for each room and day, and kept apart:
//   - when is it in use? The calendar's own times, exactly as booked.
//   - when could I book it? Whatever `computeAvailability` would sell, so this page
//     and the booking form cannot disagree about buffers or minimum lengths.
// What is left over (set-up time beside a booking, or a gap too short to hire) is
// a `gap`: empty, but not bookable. It is never described as free.

import type { RoomBookingConfig } from './config.ts';
import { computeAvailability, datesBetween } from './availability.ts';
import {
  addMinutes, instantToLocalDate, instantToLocalTime, londonToInstant, mergeIntervals,
} from './time.ts';
import type { Interval, LocalDate } from './time.ts';

/** `busy: null` when that calendar could not be read. */
export interface RoomWeekInput { room: RoomBookingConfig; busy: Interval[] | null }

/** A stretch of the opening-hours bar, as percentages of it. */
export interface BarSegment { kind: 'busy' | 'gap'; left: number; width: number }

export interface RoomDay {
  slug: string;
  name: string;
  /** `unknown` means exactly that. It must never be drawn or worded as free. */
  status: 'known' | 'unknown';
  inUse: string[];
  /** Times that can still be booked. */
  bookable: string[];
  /** Said in place of `bookable` when it is empty. */
  note: string;
  bar: BarSegment[];
  /** How far through opening hours it is now, 0-100. Null unless this is today. */
  nowAt: number | null;
}

export interface DayView {
  date: LocalDate;
  label: string;
  isToday: boolean;
  isPast: boolean;
  rooms: RoomDay[];
}

export interface Week {
  /** Always a Monday. */
  start: LocalDate;
  end: LocalDate;
  label: string;
  isThisWeek: boolean;
  /** Mondays to link to, or null at either limit. */
  prev: LocalDate | null;
  next: LocalDate | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Calendar-date arithmetic, in UTC so a clock change cannot lose or repeat a day. */
export function addDays(date: LocalDate, days: number): LocalDate {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function mondayOf(date: LocalDate): LocalDate {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((day + 6) % 7));
}

const isRealDate = (s: string): boolean => {
  if (!DATE_RE.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
};

const fmtDate = (date: LocalDate, opts: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

function weekLabel(start: LocalDate, end: LocalDate): string {
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const sameMonth = sameYear && start.slice(5, 7) === end.slice(5, 7);
  const from = fmtDate(start, {
    day: 'numeric', ...(sameMonth ? {} : { month: 'long' }), ...(sameYear ? {} : { year: 'numeric' }),
  });
  return `${from} to ${fmtDate(end, { day: 'numeric', month: 'long', year: 'numeric' })}`;
}

/**
 * The week to show for `?week=`. Any date in a week selects it. Anything that is
 * not a date gives this week, and a date outside the limits gives the nearest week
 * inside them, so an old link still lands somewhere useful.
 *
 * The limits are this week and the furthest ahead anyone can book.
 */
export function resolveWeek(requested: string | null, now: Date, maxAdvanceDays: number): Week {
  const today = instantToLocalDate(now);
  const first = mondayOf(today);
  const last = mondayOf(addDays(today, maxAdvanceDays));
  let start = requested && isRealDate(requested) ? mondayOf(requested) : first;
  if (start < first) start = first;
  if (start > last) start = last;
  const end = addDays(start, 6);
  return {
    start,
    end,
    label: weekLabel(start, end),
    isThisWeek: start === first,
    prev: start > first ? addDays(start, -7) : null,
    next: start < last ? addDays(start, 7) : null,
  };
}

/** The days the date picker offers: today to the furthest ahead anyone can book. */
export function pickableDays(now: Date, maxAdvanceDays: number): { min: LocalDate; max: LocalDate } {
  const min = instantToLocalDate(now);
  return { min, max: addDays(min, maxAdvanceDays) };
}

/**
 * The day asked for with `?day=`, or null if it is not one the picker offers. Null
 * rather than the nearest day: marking a different date as theirs would mislead.
 */
export function resolveDay(requested: string | null, now: Date, maxAdvanceDays: number): LocalDate | null {
  if (!requested || !isRealDate(requested)) return null;
  const { min, max } = pickableDays(now, maxAdvanceDays);
  return requested >= min && requested <= max ? requested : null;
}

/** From London midnight on the first day to London midnight after the last. */
export function weekWindow(week: Pick<Week, 'start'>): Interval {
  return {
    start: londonToInstant(week.start, '00:00'),
    end: londonToInstant(addDays(week.start, 7), '00:00'),
  };
}

/** "08:00" -> "8am", "17:30" -> "5.30pm", matching the times on /book. */
export function clock(time: string): string {
  const [h, m] = time.split(':').map(Number);
  if (!m && h === 12) return 'noon';
  if (!m && h === 0) return 'midnight';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}${m ? `.${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
}

const span = ({ start, end }: Interval): string =>
  `${clock(instantToLocalTime(start))} to ${clock(instantToLocalTime(end))}`;

const clip = (intervals: Interval[], to: Interval): Interval[] => intervals
  .filter((i) => i.start < to.end && i.end > to.start)
  .map((i) => ({
    start: i.start > to.start ? i.start : to.start,
    end: i.end < to.end ? i.end : to.end,
  }));

/** What is left of `whole` once `taken` (merged, sorted) is removed. */
function subtract(whole: Interval, taken: Interval[]): Interval[] {
  const out: Interval[] = [];
  let from = whole.start;
  for (const t of clip(taken, whole)) {
    if (t.start > from) out.push({ start: from, end: t.start });
    from = t.end;
  }
  if (from < whole.end) out.push({ start: from, end: whole.end });
  return out;
}

/** Every stretch the booking form would sell some part of, by date. */
function bookableByDate(
  room: RoomBookingConfig, week: Pick<Week, 'start' | 'end'>, busy: Interval[], now: Date,
): Map<LocalDate, Interval[]> {
  const { days } = computeAvailability({ room, from: week.start, to: week.end, busy, now });
  return new Map(days.map((d) => [d.date, mergeIntervals(d.slots.map((s) => {
    const start = new Date(s.start);
    return { start, end: addMinutes(start, s.maxDurationMins) };
  }))]));
}

export function buildWeek(inputs: RoomWeekInput[], week: Pick<Week, 'start' | 'end'>, now: Date): DayView[] {
  const today = instantToLocalDate(now);

  const rooms = inputs.map(({ room, busy }) => {
    if (!busy) return { room, busy, sellable: null, everSellable: null };
    // For today and days gone, whose bars show the shape of the whole day: worked out
    // as if the week were still ahead and open for booking.
    const timeless = { ...room, minNoticeHours: 0, maxAdvanceDays: 366 };
    return {
      room,
      busy: mergeIntervals(busy),
      sellable: bookableByDate(room, week, busy, now),
      everSellable: bookableByDate(timeless, week, busy, londonToInstant(addDays(week.start, -1), '00:00')),
    };
  });

  return datesBetween(week.start, week.end).map((date) => {
    const isPast = date < today;
    const isToday = date === today;
    const wholeDay = { start: londonToInstant(date, '00:00'), end: londonToInstant(addDays(date, 1), '00:00') };
    const weekday = fmtDate(date, { weekday: 'short' }).toLowerCase().slice(0, 3);

    return {
      date,
      label: fmtDate(date, { weekday: 'long', day: 'numeric', month: 'long' }),
      isToday,
      isPast,
      rooms: rooms.map(({ room, busy, sellable, everSellable }): RoomDay => {
        const base = { slug: room.slug, name: room.shortName, inUse: [], bookable: [], bar: [], nowAt: null };
        if (!busy || !sellable || !everSellable) {
          return { ...base, status: 'unknown', note: "Can't check right now" };
        }

        const used = clip(busy, wholeDay);
        const hours = room.openingHours.find((h) => h.day === weekday);
        if (!hours) {
          return { ...base, status: 'known', inUse: used.map(span), note: 'Closed' };
        }

        const open = { start: londonToInstant(date, hours.from), end: londonToInstant(date, hours.to) };
        const length = open.end.getTime() - open.start.getTime();
        const at = (d: Date): number => ((d.getTime() - open.start.getTime()) / length) * 100;
        const segment = (kind: BarSegment['kind']) => (i: Interval): BarSegment =>
          ({ kind, left: at(i.start), width: at(i.end) - at(i.start) });

        const covers = (i: Interval): boolean => i.start <= open.start && i.end >= open.end;
        const usedAllHours = used.some(covers);
        // Midnight to midnight only: a booking that merely fills opening hours keeps
        // its times, and so does anything else in use that day.
        const usedAllDay = used.some((i) => i.start <= wholeDay.start && i.end >= wholeDay.end);
        const canBook = sellable.get(date) ?? [];
        const occupied = clip(busy, open);
        // A day still to come is drawn as it can really be booked, so one past the
        // booking horizon is not green. Today and before keep their whole shape.
        const drawnFree = (date > today ? canBook : everSellable.get(date)) ?? [];
        const gaps = subtract(open, mergeIntervals([...occupied, ...drawnFree]));

        let note = '';
        if (canBook.length === 0) {
          if (isPast) note = used.length ? '' : 'Was not in use';
          else if (usedAllHours) note = '';
          else if (date >= instantToLocalDate(addMinutes(now, room.maxAdvanceDays * 1440))) {
            note = 'Not open for booking yet';
          } else note = isToday ? 'No more time to book today' : 'No time left to book';
        }

        return {
          ...base,
          status: 'known',
          inUse: usedAllDay ? ['all day'] : used.map(span),
          bookable: canBook.length === 1 && covers(canBook[0]) ? ['all day'] : canBook.map(span),
          note,
          bar: [...occupied.map(segment('busy')), ...gaps.map(segment('gap'))],
          nowAt: isToday ? Math.min(100, Math.max(0, at(now))) : null,
        };
      }),
    };
  });
}
