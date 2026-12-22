// Who may open /fire-alarm-test, and how they prove it.
//
// Two doors (spec/fire-alarm-test/README.md):
//   - any @meadowbrookdartington.org Google account (hosted-domain check, no list)
//   - an emailed link, only to addresses marked Active on the sheet's Testers tab
//
// The signed-in page shows the alarm panel code, so identity is proved before
// anything is shown, and re-checked on every request: an external tester set to
// Active = FALSE is locked out of a 30-day session on their next visit.
//
// Same HMAC core and secret as admin sessions and booking links, under its own
// domain-separated key, with a `typ` field so a session can never be used as a
// link or the other way round. `mb_firetest` and `mb_admin` grant nothing to each
// other.

import { randomUUID } from 'node:crypto';
import { env } from '../booking/env.ts';
import { signValue, verifyValue } from '../booking/signed.ts';
import type { SignInMethod } from './log.ts';

export const FIRETEST_COOKIE = 'mb_firetest';
/** Ties a Google callback to the browser that started it. */
export const FIRETEST_STATE_COOKIE = 'mb_firetest_state';
export const FIRETEST_PATH = '/fire-alarm-test';
export const WORKSPACE_DOMAIN = 'meadowbrookdartington.org';

export const SESSION_DAYS = 30;
export const LINK_MINUTES = 15;
/**
 * The link inside a rota reminder. It is sent on Thursday morning for a test on
 * Friday that may be done late, so it lasts until the next reminder. Still single
 * use, and still refused if the tester is no longer Active when it is used.
 */
export const REMINDER_LINK_MINUTES = 7 * 24 * 60;

function key(): string {
  const s = env('BOOKING_MAGIC_LINK_SECRET');
  if (!s) throw new Error('BOOKING_MAGIC_LINK_SECRET is not set');
  return `firetest:${s}`;
}

export const isWorkspaceEmail = (email: string | null | undefined): boolean =>
  !!email && email.trim().toLowerCase().endsWith(`@${WORKSPACE_DOMAIN}`);

export interface Tester {
  email: string;
  name: string;
  organisation: string;
  active: boolean;
}

export interface Identity {
  email: string;
  name: string;
  /** Prefill for "Testing on behalf of". */
  org: string;
  via: SignInMethod;
  isWorkspace: boolean;
}

interface SessionPayload { typ: 's'; email: string; name: string; org: string; via: SignInMethod; exp: number }
interface LinkPayload { typ: 'l'; jti: string; email: string; exp: number }

export function signSession(id: Omit<Identity, 'isWorkspace'>, now = new Date()): string {
  const payload: SessionPayload = {
    typ: 's', email: id.email.toLowerCase(), name: id.name, org: id.org, via: id.via,
    exp: Math.floor(now.getTime() / 1000) + SESSION_DAYS * 86_400,
  };
  return signValue(key(), payload);
}

/**
 * Verifies the cookie and re-checks the person is still entitled, against the
 * Testers tab as it is now. Workspace users must still be on the domain; external
 * users must still be listed and Active. Returns null for anything else.
 */
export function verifySession(
  cookie: string | undefined, testers: Tester[], now = new Date(),
): Identity | null {
  if (!cookie) return null; // before key(): no cookie is "signed out", even with no secret set
  const v = verifyValue<SessionPayload>(key(), cookie);
  if (!v.ok) return null;
  const p = v.payload;
  if (p?.typ !== 's' || !p.email || !p.exp || p.exp * 1000 <= now.getTime()) return null;

  if (p.via === 'google') {
    if (!isWorkspaceEmail(p.email)) return null;
    return { email: p.email, name: p.name ?? '', org: p.org || 'DRA', via: 'google', isWorkspace: true };
  }
  if (p.via === 'email-link') {
    const t = activeTester(testers, p.email);
    if (!t) return null;
    // The sheet wins over the cookie for name and org, so a correction there shows at once.
    return { email: t.email, name: t.name || p.name, org: t.organisation || p.org, via: 'email-link', isWorkspace: false };
  }
  return null;
}

export function activeTester(testers: Tester[], email: string): Tester | null {
  const e = email.trim().toLowerCase();
  return testers.find((t) => t.active && t.email === e) ?? null;
}

export function issueLink(email: string, now = new Date(), minutes = LINK_MINUTES): { token: string; jti: string; expires: Date } {
  const exp = Math.floor(now.getTime() / 1000) + minutes * 60;
  const jti = randomUUID();
  return { token: signValue(key(), { typ: 'l', jti, email: email.toLowerCase(), exp } satisfies LinkPayload), jti, expires: new Date(exp * 1000) };
}

export type LinkCheck =
  | { ok: true; jti: string; email: string }
  | { ok: false; reason: 'invalid' | 'expired' };

/** Signature and expiry only. Single use is Firestore's job (`store.ts`). */
export function verifyLink(token: string | null | undefined, now = new Date()): LinkCheck {
  if (!token) return { ok: false, reason: 'invalid' };
  const v = verifyValue<LinkPayload>(key(), token);
  if (!v.ok) return { ok: false, reason: 'invalid' };
  const p = v.payload;
  if (p?.typ !== 'l' || !p.jti || !p.email || !p.exp) return { ok: false, reason: 'invalid' };
  if (p.exp * 1000 <= now.getTime()) return { ok: false, reason: 'expired' };
  return { ok: true, jti: p.jti, email: p.email };
}

/** Cookie options for the session. */
export const sessionCookie = (secure: boolean) => ({
  httpOnly: true, sameSite: 'lax' as const, path: '/', secure, maxAge: SESSION_DAYS * 86_400,
});
