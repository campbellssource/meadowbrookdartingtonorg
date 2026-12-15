// Small shared bits for the fire-test routes.

import type { AstroCookies } from 'astro';
import { ADMIN_HEADERS } from '../booking/admin-auth.ts';
import { FIRETEST_COOKIE, verifySession } from './auth.ts';
import type { Identity } from './auth.ts';
import { getTesters, withTimeout } from './sheet.ts';

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', ...ADMIN_HEADERS },
  });

/** JSON only: a cross-site form cannot send it without a CORS preflight. */
export async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  if (!(request.headers.get('content-type') ?? '').startsWith('application/json')) return null;
  try {
    const b = await request.json();
    return b && typeof b === 'object' ? b as Record<string, unknown> : null;
  } catch { return null; }
}

/**
 * The signed-in person, re-checked against the Testers tab as it is now.
 * If the tab cannot be read, Workspace users still get in (the tab is only the
 * external allowlist) and external users do not: failing closed for the
 * people the check exists for.
 */
export async function currentIdentity(cookies: AstroCookies): Promise<Identity | null> {
  const cookie = cookies.get(FIRETEST_COOKIE)?.value;
  if (!cookie) return null;
  let testers: Awaited<ReturnType<typeof getTesters>> = [];
  try { testers = await withTimeout(getTesters(), 3000, 'Testers read'); } catch (err) {
    console.error('fire-test: could not read Testers', err instanceof Error ? err.message : String(err));
  }
  return verifySession(cookie, testers);
}

/**
 * Waits until at least `minMs` have passed since `startedAt`. The link route
 * answers every request after the same minimum, so a listed address (Firestore
 * plus Brevo) can't be told from an unlisted one (one Testers read) by timing.
 */
export async function padTo(startedAt: number, minMs: number,
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
  const left = minMs - (now() - startedAt);
  if (left > 0) await sleep(left);
}
