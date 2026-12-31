// Who may open /admin.
//
// Sign in with Google, restricted to an explicit allowlist rather than to the
// Workspace domain. A domain check would admit every account the DRA ever creates,
// including shared and service mailboxes; a list is one env var to edit and is
// auditable at a glance.
//
// This is the door to every booker's contact details and to refund buttons, so it
// gets the boring, careful version.

import { env } from './env.ts';
import { signValue, verifyValue } from './signed.ts';

const SESSION_HOURS = 12;
export const ADMIN_COOKIE = 'mb_admin';
/** Short-lived, ties an OAuth callback to the browser that started it. */
export const OAUTH_STATE_COOKIE = 'mb_admin_state';

const listFrom = (name: string): string[] => (env(name) ?? '')
  .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

export const adminEmails = (): string[] => listFrom('BOOKING_ADMIN_EMAILS');

/**
 * /admin/gift-aid has its own, narrower list (spec/gift-aid/01): donors' home
 * addresses are for the treasurer and bookkeeper, not everyone who runs bookings.
 */
export const giftAidAdminEmails = (): string[] => listFrom('GIFT_AID_ADMIN_EMAILS');

/**
 * /admin/pool-survey: the pool working group, who need the survey results and
 * nothing else. Responses are anonymous, so bookings and Gift Aid admins may see
 * them too.
 */
export const poolSurveyAdminEmails = (): string[] => listFrom('POOL_SURVEY_ADMIN_EMAILS');

export type Allowlist = (email: string | null | undefined) => boolean;

/** May use the bookings admin. */
export const isAllowed: Allowlist = (email) =>
  !!email && adminEmails().includes(email.trim().toLowerCase());

/** May use /admin/gift-aid. */
export const isGiftAidAdmin: Allowlist = (email) =>
  !!email && giftAidAdminEmails().includes(email.trim().toLowerCase());

/** May see /admin/pool-survey: the pool group's own list, or any other admin. */
export const isPoolSurveyAdmin: Allowlist = (email) =>
  !!email && (poolSurveyAdminEmails().includes(email.trim().toLowerCase()) || isAllowed(email) || isGiftAidAdmin(email));

/** May sign in at all. Each page then checks its own list through verifySession. */
export const canSignIn: Allowlist = (email) => isAllowed(email) || isGiftAidAdmin(email) || isPoolSurveyAdmin(email);

/** Where to land after signing in: bookings if allowed there, then Gift Aid, then the pool survey. */
export const adminHome = (email: string): string => {
  if (isAllowed(email)) return '/admin/bookings';
  if (isGiftAidAdmin(email)) return '/admin/gift-aid';
  return '/admin/pool-survey';
};

/**
 * Local sign-in without a Google OAuth client.
 *
 * Refused outright in production regardless of the flag, because the failure mode
 * of getting this wrong is "anyone can open the admin".
 */
export function devLoginAllowed(): boolean {
  if (process.env.NODE_ENV === 'production') return false;
  return env('BOOKING_ADMIN_DEV_LOGIN') === 'true';
}

function secret(): string {
  const s = env('BOOKING_MAGIC_LINK_SECRET');
  if (!s) throw new Error('BOOKING_MAGIC_LINK_SECRET is not set');
  // Domain-separated from booking tokens: an admin session and a magic link must
  // never be interchangeable even though they share a key.
  return `admin:${s}`;
}

export function signSession(email: string, now = new Date()): string {
  const exp = Math.floor(now.getTime() / 1000) + SESSION_HOURS * 3600;
  return signValue(secret(), { email: email.toLowerCase(), exp });
}

export function verifySession(
  cookie: string | undefined, now = new Date(), allowed: Allowlist = isAllowed,
): string | null {
  // Before secret(): signed-out visitors have no cookie, and previews have no
  // secret. That must be "not signed in", not a server error.
  if (!cookie) return null;
  const v = verifyValue<{ email?: string; exp?: number }>(secret(), cookie);
  if (!v.ok) return null;
  const { email, exp } = v.payload ?? {};
  if (!email || !exp || exp * 1000 <= now.getTime()) return null;
  // Re-checked on every request, not just at sign-in: removing someone from the
  // allowlist must lock them out immediately, not in twelve hours.
  return allowed(email) ? String(email).toLowerCase() : null;
}

export const ADMIN_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store, private',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
};
