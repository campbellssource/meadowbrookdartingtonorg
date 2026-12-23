// The day-before reminder.

import { Timestamp } from '@google-cloud/firestore';
import { getDb } from './store.ts';
import type { Booking } from './store.ts';
import { getRoomConfig } from './config-reader.ts';
import { issue } from './token.ts';
import { recordToken } from './store.ts';
import { send, reminderEmail } from './email.ts';
import { doorCodeOf } from './door-code.ts';

export interface ReminderReport { sent: number; skipped: number; failed: number }

/**
 * Sends reminders for bookings starting in the next 24 to 48 hours.
 *
 * The window is wider than a day and `reminderSentAt` is stamped, so the job can
 * be run twice, run late, or miss a day without either double-sending or silently
 * skipping someone.
 */
export async function sendReminders(origin: string, now = new Date()): Promise<ReminderReport> {
  const db = await getDb();
  const report: ReminderReport = { sent: 0, skipped: 0, failed: 0 };

  const from = new Date(now.getTime() + 12 * 3600_000);
  const to = new Date(now.getTime() + 48 * 3600_000);
  const snap = await db.collection('bookings')
    .where('start', '>=', Timestamp.fromDate(from))
    .where('start', '<=', Timestamp.fromDate(to))
    .get();

  for (const doc of snap.docs) {
    const b = doc.data() as Booking & { reminderSentAt?: Timestamp | null };
    if (b.status !== 'confirmed') { report.skipped += 1; continue; }
    // Imported Acuity bookings (`17`). Acuity sent its own reminders at the time, and
    // these people never gave us their address for this system to email them from.
    if (b.source === 'acuity') { report.skipped += 1; continue; }
    if (b.reminderSentAt) { report.skipped += 1; continue; }
    // A booking made after the reminder would have gone out does not need one:
    // the confirmation email is minutes old and says the same things.
    if (b.createdAt.toDate() > from) { report.skipped += 1; continue; }

    try {
      const room = await getRoomConfig(b.room);
      const { token, jti } = issue(doc.id, b.customer.email, b.end.toDate());
      await recordToken(jti, doc.id, b.customer.email);
      await send(reminderEmail({
        to: b.customer.email,
        roomName: room?.shortName ?? b.room,
        start: b.start.toDate(), end: b.end.toDate(),
        pricePence: b.pricePence, reference: doc.id,
        manageUrl: `${origin}/bookings/${doc.id}?t=${token}`,
        capacityNote: room?.capacityNote,
        gettingIn: room?.gettingIn,
        beforeYouGo: room?.beforeYouGo,
        doorCode: doorCodeOf(b),
      }));
      await doc.ref.update({ reminderSentAt: Timestamp.now() });
      report.sent += 1;
    } catch (err) {
      report.failed += 1;
      console.error('reminders: failed', { ref: doc.id, err: String(err) });
    }
  }

  return report;
}
