import type { APIRoute } from 'astro';
import { getZones, addToBrevoList } from '../../lib/leaflet.ts';
import type { ClaimOutcome } from '../../lib/leaflet.ts';
import { recordClaim, isSheetConfigured } from '../../lib/leaflet-sheet.ts';
import { rateLimitLocal } from '../../lib/booking/cache.ts';

/**
 * Same defences as /api/subscribe: a hidden field people never fill in, and a cap
 * per address. A claim here writes to the zone sheet as well as the Brevo
 * leaflet list, so a bot getting through would also take zones off the map.
 */
const HONEYPOT_FIELD = 'website';
const CLAIMS_PER_HOUR = 10;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export const POST: APIRoute = async ({ request, clientAddress }) => {
  let email = '';
  let firstName = '';
  let lastName = '';
  let phone = '';
  let zones: string[] = [];
  let honeypot = '';

  try {
    const body = await request.json();
    email = String(body.email ?? '').trim();
    firstName = String(body.firstName ?? '').trim();
    lastName = String(body.lastName ?? '').trim();
    phone = String(body.phone ?? '').trim();
    zones = Array.isArray(body.zones) ? body.zones.map((z: unknown) => String(z)) : [];
    honeypot = String(body[HONEYPOT_FIELD] ?? '').trim();
  } catch {
    return json({ error: 'Invalid request.' }, 400);
  }

  // A bot gets the reply a person would get -- a lead role on each zone it asked
  // for -- but nothing is recorded and Brevo is never called.
  if (honeypot) {
    console.warn(`Leaflet honeypot filled; dropping claim for ${email}.`);
    const outcomes: ClaimOutcome[] = [...new Set(zones.map((z) => z.trim()))]
      .filter(Boolean)
      .map((zone) => ({ zone, role: 'primary' }));
    return json({ success: true, outcomes });
  }
  if (clientAddress && !rateLimitLocal(`leaflet:${clientAddress}`, CLAIMS_PER_HOUR, 60)) {
    return json({ error: 'Too many sign-ups from here. Please try again in an hour.' }, 429);
  }

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: 'Please enter a valid email address.' }, 400);
  }
  if (zones.length === 0) {
    return json({ error: 'Please choose at least one zone.' }, 400);
  }
  if (!isSheetConfigured()) {
    return json({ error: 'Sign-ups are not available right now. Please try again later.' }, 503);
  }

  try {
    // Only record real zone names from the map; de-dupe.
    const valid = new Set((await getZones()).map((z) => z.name));
    const requested = [...new Set(zones.map((z) => z.trim()))].filter((z) => valid.has(z));
    if (requested.length === 0) {
      return json({ error: 'Please choose at least one valid zone.' }, 400);
    }

    const fullName = [firstName, lastName].filter(Boolean).join(' ');
    const outcomes = await recordClaim({ email, name: fullName, phone, zones: requested });

    // Add to the mailing list (best-effort; never blocks the claim).
    await addToBrevoList({ email, firstName, lastName }).catch((e) =>
      console.warn('Brevo add error:', e)
    );

    return json({ success: true, outcomes });
  } catch (err) {
    console.error('leaflet-claim error:', err);
    return json({ error: 'Something went wrong saving your sign-up. Please try again.' }, 502);
  }
};
