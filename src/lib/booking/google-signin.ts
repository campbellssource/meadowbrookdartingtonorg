// The Google half of "Sign in with Google": exchange the code, then have Google
// verify the ID token rather than decoding it locally. Shared by /admin and
// /fire-alarm-test, which differ only in who they then let in.

import { timingSafeEqual } from 'node:crypto';

export type GoogleIdentity =
  | { ok: true; email: string; hd: string | null; name: string | null }
  | { ok: false; why: 'exchange' | 'verify' };

/** Constant-time comparison of the OAuth `state` cookie and parameter. */
export function stateMatches(expected: string | undefined, received: string | null): boolean {
  if (!expected || !received) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function verifyGoogleCode(
  code: string, clientId: string, clientSecret: string, redirectUri: string,
): Promise<GoogleIdentity> {
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code, client_id: clientId, client_secret: clientSecret,
      redirect_uri: redirectUri, grant_type: 'authorization_code',
    }),
  });
  if (!tokenRes.ok) return { ok: false, why: 'exchange' };
  const { id_token: idToken } = await tokenRes.json() as { id_token?: string };
  if (!idToken) return { ok: false, why: 'exchange' };

  // Verified by Google rather than decoded locally: this is the whole basis of
  // the session, so it does not get parsed on trust.
  const infoRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
  if (!infoRes.ok) return { ok: false, why: 'verify' };
  const info = await infoRes.json() as {
    email?: string; email_verified?: string | boolean; aud?: string; hd?: string; name?: string;
  };
  if (info.aud !== clientId) return { ok: false, why: 'verify' };
  if (String(info.email_verified) !== 'true' || !info.email) return { ok: false, why: 'verify' };
  return { ok: true, email: info.email.toLowerCase(), hd: info.hd ?? null, name: info.name ?? null };
}
