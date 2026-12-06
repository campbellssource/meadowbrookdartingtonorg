// Turning a Square notification into a donation record.
//
// The rules, from spec/gift-aid/01:
//
//   - Only a payment Square reports COMPLETED records anything, and that status is
//     read back from Square's API, never taken from the webhook body.
//   - Only payments this site started as donations count. A subscription sees every
//     payment on the account -- room bookings, the card reader, the raffle -- and a
//     payment we did not create a DI- intent for is none of this code's business.
//   - Duplicates are harmless because recording is a state check in a transaction,
//     not because event ids are remembered.
//
// Dependencies are passed in, so the whole path runs in tests against memory.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIntentId } from './ids.ts';
import { buildOnlineRecords } from './records.ts';
import type { GiftAidStore, OnlineRecords } from './store.ts';
import type { Donation, DonationIntent } from './types.ts';

export interface SquarePayment {
  id: string;
  status: string;
  reference_id?: string;
  amount_money?: { amount?: number };
  updated_at?: string;
  created_at?: string;
  card_details?: { card_payment_timeline?: { captured_at?: string } };
}

export interface SquareRefund {
  id: string;
  status: string;
  payment_id?: string;
  amount_money?: { amount?: number };
}

export interface WebhookDeps {
  store: GiftAidStore;
  getPayment(id: string): Promise<SquarePayment | null>;
  getRefund(id: string): Promise<SquareRefund | null>;
  /** Runs after a new donation is committed: email and sheet. Must not throw. */
  afterRecorded(records: OnlineRecords, intent: DonationIntent): Promise<void>;
  /** Runs after a refund is applied: sheet and an alert. Must not throw. */
  afterRefunded(donation: Donation, refundPence: number): Promise<void>;
  now?: () => Date;
}

export type WebhookResult =
  | 'recorded' | 'duplicate' | 'refunded' | 'refund-duplicate'
  | 'ignored' | 'not-completed' | 'unknown-intent' | 'not-found'
  /** A refund for one of our payments that is not recorded yet: Square should retry. */
  | 'retry-later';

/**
 * When the money was taken. Not `updated_at`, which moves with any later change to
 * the payment (a refund, say) and could put a late-recorded gift on the wrong day,
 * or in the wrong tax year.
 */
export function paymentTakenAt(payment: SquarePayment, now: Date): Date {
  return new Date(payment.card_details?.card_payment_timeline?.captured_at ?? payment.created_at ?? now.toISOString());
}

export type RecordPaymentResult = Extract<WebhookResult, 'recorded' | 'duplicate' | 'ignored' | 'not-completed' | 'unknown-intent'>;

/**
 * Records a payment Square has told us about, if it is one of our donations and
 * complete. Shared by the webhook and by /api/donate straight after the charge, so
 * a donation is recorded even if no webhook ever arrives. Whichever runs second
 * finds it already recorded.
 */
export async function recordCompletedPayment(
  payment: SquarePayment, deps: Pick<WebhookDeps, 'store' | 'afterRecorded' | 'now'>,
): Promise<RecordPaymentResult> {
  const now = deps.now ?? (() => new Date());
  if (!isIntentId(payment.reference_id)) return 'ignored';
  if (payment.status !== 'COMPLETED') return 'not-completed';

  const amountPence = Number(payment.amount_money?.amount);
  if (!Number.isInteger(amountPence) || amountPence <= 0) return 'ignored';
  const at = paymentTakenAt(payment, now());

  const result = await deps.store.recordOnlineDonation(payment.reference_id, (intent) =>
    buildOnlineRecords(intent, { id: payment.id, amountPence, at }, now()));

  if (result.outcome === 'unknown-intent') return 'unknown-intent';
  if (result.outcome === 'duplicate') return 'duplicate';
  await deps.afterRecorded(result.records, result.intent);
  return 'recorded';
}

interface SquareEvent {
  type?: string;
  data?: { object?: { payment?: { id?: string }; refund?: { id?: string } } };
}

export async function processDonationEvent(event: SquareEvent, deps: WebhookDeps): Promise<WebhookResult> {
  const now = deps.now ?? (() => new Date());
  const type = String(event.type ?? '');
  const object = event.data?.object ?? {};

  if (type.startsWith('payment.')) {
    const id = object.payment?.id;
    if (!id) return 'ignored';
    const payment = await deps.getPayment(id);
    if (!payment) return 'not-found';
    return recordCompletedPayment(payment, deps);
  }

  if (type.startsWith('refund.')) {
    const id = object.refund?.id;
    if (!id) return 'ignored';
    const refund = await deps.getRefund(id);
    if (!refund) return 'not-found';
    // PENDING refunds are not money returned yet; Square sends refund.updated when it is.
    if (refund.status !== 'COMPLETED') return 'not-completed';
    if (!refund.payment_id) return 'ignored';

    const donation = await deps.store.findDonationByPaymentId(refund.payment_id);
    if (!donation) {
      // Square does not promise order: a refund can arrive before the payment that
      // records the gift. Dropping it would leave the gift Received, and claimable.
      // If the payment is one of ours, ask Square to try again later.
      const payment = await deps.getPayment(refund.payment_id);
      return payment && isIntentId(payment.reference_id) ? 'retry-later' : 'ignored';
    }
    const refundPence = Number(refund.amount_money?.amount ?? 0);
    const result = await deps.store.applyRefund(donation.id, refund.id, refundPence, now());
    if (result.outcome === 'duplicate') return 'refund-duplicate';
    await deps.afterRefunded(result.donation, refundPence);
    return 'refunded';
  }

  return 'ignored';
}

/** Square signs the notification URL concatenated with the raw body. */
export function verifySquareSignature(
  key: string | undefined, notificationUrl: string, rawBody: string, signature: string | null,
): boolean {
  if (!key || !signature) return false;
  const expected = createHmac('sha256', key).update(notificationUrl + rawBody).digest('base64');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
