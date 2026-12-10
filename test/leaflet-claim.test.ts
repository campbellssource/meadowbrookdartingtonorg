import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { POST } from '../src/pages/api/leaflet-claim.ts';

// The leaflet sign-up writes to the zone sheet and the Brevo leaflet list, so it
// gets the same bot defences as the newsletter form: a honeypot and a per-address
// cap. Both are checked before anything external is touched.

const realFetch = globalThis.fetch;
let fetched = 0;
afterEach(() => { globalThis.fetch = realFetch; });

function post(body: unknown, ip?: string): Promise<Response> {
  globalThis.fetch = (async () => { fetched++; return new Response('{}'); }) as typeof fetch;
  const request = new Request('https://meadowbrookdartington.org/api/leaflet-claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return POST({ request, clientAddress: ip } as any) as Promise<Response>;
}

const claim = { email: 'rosa@example.com', firstName: 'Rosa', zones: ['Cott'] };

describe('the leaflet honeypot', () => {
  test('a filled hidden field gets a believable reply and touches nothing', async () => {
    fetched = 0;
    const res = await post({ ...claim, zones: ['Cott', 'Cott', 'Brimhay'], website: 'http://spam.example' });
    assert.equal(res.status, 200);
    // Shaped like a real claim, so a bot cannot spot the trap by an empty result.
    assert.deepEqual(await res.json(), {
      success: true,
      outcomes: [{ zone: 'Cott', role: 'primary' }, { zone: 'Brimhay', role: 'primary' }],
    });
    assert.equal(fetched, 0);
  });

  test('the form carries the field the endpoint checks', () => {
    const page = readFileSync(new URL('../src/pages/deliver-leaflets.astro', import.meta.url), 'utf8');
    assert.match(page, /name="website"[^>]*tabindex="-1"/);
    assert.match(page, /website: \(el\('website'\)/);
  });
});

describe('the leaflet rate limit', () => {
  test('an eleventh claim from one address in an hour is refused', async () => {
    let last: Response | undefined;
    // Invalid zones would fail later; the limit is checked first, so a bare body
    // with a honeypot-free payload is enough to count against it.
    for (let i = 0; i < 11; i++) last = await post({ email: 'x@example.com', zones: [] }, '198.51.100.7');
    assert.equal(last!.status, 429);
  });
});
