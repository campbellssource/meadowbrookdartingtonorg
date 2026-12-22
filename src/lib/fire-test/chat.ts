// The Facilities Google Chat space, through an incoming webhook: the same
// pattern as ttlock-calendar-integration (`src/utils/chatAlerts.ts`).
//
// The webhook URL carries its own key, so it is a secret: never logged, never in
// an error message, and never set on PR previews.

import { env } from '../booking/env.ts';

export const CHAT_TIMEOUT_MS = 10_000;

export const chatConfigured = (): boolean => !!env('FIRE_TEST_CHAT_WEBHOOK_URL');

/** Posts plain text. Throws if it was not accepted, so the caller can email instead. */
export async function postChat(text: string): Promise<void> {
  const url = env('FIRE_TEST_CHAT_WEBHOOK_URL');
  if (!url) throw new Error('FIRE_TEST_CHAT_WEBHOOK_URL is not set');
  const res = await fetch(url, {
    method: 'POST', signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(`Google Chat answered ${res.status}`);
}
