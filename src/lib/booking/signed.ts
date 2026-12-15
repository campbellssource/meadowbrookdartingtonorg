// The one HMAC sign/verify used by every signed value on the site: admin sessions,
// booking magic links, fire-test sessions and fire-test links.
//
// `body.signature`, both base64url, body is JSON. Callers pass a domain-separated
// key (`admin:…`, `firetest:…`) so a value minted for one purpose can never be
// accepted as another even though they share BOOKING_MAGIC_LINK_SECRET.
//
// Hand-rolled rather than a JWT library: the payloads are a handful of fields we
// fully control, and a JWT brings a dependency plus the algorithm-confusion
// footgun for no benefit at this size.

import { createHmac, timingSafeEqual } from 'node:crypto';

const mac = (key: string, body: string): string =>
  createHmac('sha256', key).update(body).digest('base64url');

export function signValue(key: string, payload: unknown): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${mac(key, body)}`;
}

export type Verified<T> =
  | { ok: true; payload: T }
  | { ok: false; reason: 'malformed' | 'bad-signature' };

/** Signature only. Expiry and contents are the caller's to check. */
export function verifyValue<T>(key: string, value: string | undefined | null): Verified<T> {
  if (!value) return { ok: false, reason: 'malformed' };
  const dot = value.indexOf('.');
  if (dot <= 0 || dot === value.length - 1) return { ok: false, reason: 'malformed' };
  const body = value.slice(0, dot);
  // Constant-time, and length-checked first because timingSafeEqual throws on a
  // length mismatch -- which would itself be a timing signal.
  const a = Buffer.from(value.slice(dot + 1));
  const b = Buffer.from(mac(key, body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: 'bad-signature' };
  try {
    return { ok: true, payload: JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T };
  } catch {
    return { ok: false, reason: 'malformed' };
  }
}
