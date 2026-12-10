// Where postcode sectors are, for the results map.
//
// The survey keeps only the sector ("TQ9 6"), so the map plots one point per
// sector: the average position of that sector's postcodes, from postcodes.io
// (free, open data from the ONS, no key). If the sector lookup finds nothing,
// the district's centre ("TQ9") is used and the point is marked approximate.
//
// Sector positions never change, so each is looked up once and kept in
// Firestore (`postcodeSectorCentroids`). A lookup that fails is simply left off
// the map and listed in the table under it; the page never waits more than a
// few seconds on postcodes.io.

import { getDb } from '../booking/store.ts';

export interface Point { lat: number; lng: number; approximate: boolean }

export interface GeoCache {
  get(sectors: string[]): Promise<Map<string, Point>>;
  put(sector: string, p: Point): Promise<void>;
}

const API = 'https://api.postcodes.io';
const TIMEOUT_MS = 4000;

async function getJson(url: string, fetchFn: typeof fetch): Promise<any | null> {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** One sector's position from postcodes.io, or null. */
export async function lookupSector(sector: string, fetchFn: typeof fetch = fetch): Promise<Point | null> {
  const data = await getJson(`${API}/postcodes?q=${encodeURIComponent(sector)}&limit=100`, fetchFn);
  const pts = ((data?.result ?? []) as any[])
    .filter((r) => typeof r?.postcode === 'string' && r.postcode.startsWith(`${sector}`)
      && typeof r.latitude === 'number' && typeof r.longitude === 'number');
  if (pts.length > 0) {
    return {
      lat: pts.reduce((s, r) => s + r.latitude, 0) / pts.length,
      lng: pts.reduce((s, r) => s + r.longitude, 0) / pts.length,
      approximate: false,
    };
  }
  const district = sector.split(' ')[0];
  const out = await getJson(`${API}/outcodes/${encodeURIComponent(district)}`, fetchFn);
  const r = out?.result;
  if (r && typeof r.latitude === 'number' && typeof r.longitude === 'number') {
    return { lat: r.latitude, lng: r.longitude, approximate: true };
  }
  return null;
}

const COLLECTION = 'postcodeSectorCentroids';
const docId = (sector: string) => sector.replace(/\s+/g, '_');

export const firestoreGeoCache: GeoCache = {
  async get(sectors) {
    const out = new Map<string, Point>();
    if (sectors.length === 0) return out;
    const db = await getDb();
    const snaps = await db.getAll(...sectors.map((s) => db.collection(COLLECTION).doc(docId(s))));
    snaps.forEach((snap, i) => { if (snap.exists) out.set(sectors[i], snap.data() as Point); });
    return out;
  },
  async put(sector, p) {
    const db = await getDb();
    await db.collection(COLLECTION).doc(docId(sector)).set({ ...p, sector, lookedUpAt: new Date() });
  },
};

/** Positions for every sector it can find. Never throws. */
export async function locateSectors(
  sectors: string[], cache: GeoCache = firestoreGeoCache, fetchFn: typeof fetch = fetch,
): Promise<Map<string, Point>> {
  let found = new Map<string, Point>();
  try {
    found = await cache.get(sectors);
  } catch (err) {
    console.error('pool-survey/geo: cache read failed', err instanceof Error ? err.message : err);
  }
  const missing = sectors.filter((s) => !found.has(s));
  // A few at a time: polite to a free service, and a first visit with dozens of
  // new sectors still finishes in a few seconds.
  for (let i = 0; i < missing.length; i += 6) {
    const batch = missing.slice(i, i + 6);
    const points = await Promise.all(batch.map((s) => lookupSector(s, fetchFn)));
    for (const [j, p] of points.entries()) {
      if (!p) continue;
      found.set(batch[j], p);
      cache.put(batch[j], p).catch(() => undefined);
    }
  }
  return found;
}
