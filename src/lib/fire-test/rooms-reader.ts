// Fetches what `rooms.ts` works on. Split from it so the rules stay testable
// without the CMS or Google, as `booking/config-reader.ts` is from `config.ts`.

import { AVAILABILITY_TTL_MS, cached } from '../booking/cache.ts';
import { fetchBusy } from '../booking/calendar.ts';
import { getBookableRooms } from '../booking/config-reader.ts';
import { londonDayWindow, roomsToday } from './rooms.ts';
import type { RoomBusy, RoomsToday } from './rooms.ts';
import { withTimeout } from './sheet.ts';

/** The page must not wait long for this: the code and the form matter more. */
const ROOMS_TIMEOUT_MS = 4000;

/** Never throws: a room it cannot read comes back as unknown. */
export async function getRoomsToday(now = new Date()): Promise<RoomsToday> {
  let rooms: RoomBusy[] = [];
  try {
    const { start, end } = londonDayWindow(now);
    rooms = await Promise.all((await getBookableRooms()).map(async ({ slug, shortName: name, calendarId }) => {
      try {
        const busy = await withTimeout(
          cached(`firetest|rooms|${slug}|${start.toISOString()}`, AVAILABILITY_TTL_MS, () => fetchBusy(calendarId, start, end)),
          ROOMS_TIMEOUT_MS, `${name} calendar`,
        );
        return { name, busy };
      } catch (err) {
        console.error('fire-test: could not read a room calendar', { room: slug, message: err instanceof Error ? err.message : String(err) });
        return { name, busy: null };
      }
    }));
  } catch (err) {
    console.error('fire-test: could not read the rooms', err instanceof Error ? err.message : String(err));
  }
  return roomsToday(rooms, now);
}
