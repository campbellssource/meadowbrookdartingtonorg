// Magic-link tokens.
//
// Identity here is "demonstrably controls the email address the booking was made
// with" (D5). No accounts, no passwords -- so the token in the emailed link is the
// entire authorisation story, and it has to be boring and correct.
//
// Hand-rolled rather than a JWT library: the payload is four fields we fully
// control, and a JWT brings a dependency plus the algorithm-confusion footgun
// (`alg: none`, HS/RS confusion) for no benefit at this size.

import { randomUUID } from 'node:crypto';
import { env } from './env.ts';
import { signValue, verifyValue } from './signed.ts';

export interface TokenPayload {
  /** Token id. Logged instead of the token, and the key for revocation. */
  jti: string;
  ref: string;
  email: string;
  /** Expiry, epoch seconds. */
  exp: number;
}

export type VerifyResult =
  | { ok: true; payload: TokenPayload }
  | { ok: false; reason: 'malformed' | 'bad-signature' | 'expired' | 'not-configured' };

function secret(): string | null {
  return env('BOOKING_MAGIC_LINK_SECRET') ?? null;
}

/** Tokens last until 30 days past the booking's end: "it was in that email somewhere". */
export function expiryFor(bookingEnd: Date): number {
  return Math.floor((bookingEnd.getTime() + 30 * 86_400_000) / 1000);
}

export function issue(ref: string, email: string, bookingEnd: Date): { token: string; jti: string } {
  const key = secret();
  if (!key) throw new Error('BOOKING_MAGIC_LINK_SECRET is not set');
  const payload: TokenPayload = {
    jti: randomUUID(), ref, email: email.toLowerCase(), exp: expiryFor(bookingEnd),
  };
  return { token: signValue(key, payload), jti: payload.jti };
}

/**
 * Verifies signature and expiry. Says nothing about revocation -- that needs
 * Firestore and lives in `session.ts`, so this stays pure and testable.
 */
export function verify(token: string, now = new Date()): VerifyResult {
  const key = secret();
  if (!key) return { ok: false, reason: 'not-configured' };

  const v = verifyValue<TokenPayload>(key, token);
  if (!v.ok) return { ok: false, reason: v.reason };
  const payload = v.payload;
  if (!payload?.jti || !payload?.ref || !payload?.email || !payload?.exp) {
    return { ok: false, reason: 'malformed' };
  }
  if (payload.exp * 1000 <= now.getTime()) return { ok: false, reason: 'expired' };

  return { ok: true, payload };
}
