import type { APIRoute } from 'astro';
import { FIRETEST_COOKIE } from '../../../lib/fire-test/auth.ts';
import { json } from '../../../lib/fire-test/http.ts';

export const prerender = false;

export const POST: APIRoute = async ({ cookies }) => {
  cookies.delete(FIRETEST_COOKIE, { path: '/' });
  return json({ ok: true });
};
