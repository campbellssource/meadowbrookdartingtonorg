// Full postcode -> small statistical area and its deprivation decile.
//
// Asked for by the Totnes Town Council clerk, to see whether the pool would reach
// the more deprived parts of the area (Bridgetown, for one). The postcode sector
// is too coarse for that, and keeping full postcodes would make responses close
// to identifiable (a postcode is ~15 households). So:
//
//   1. the full postcode is looked up once, at submission, on postcodes.io
//      (free, ONS open data) for its 2021 LSOA: ~1,500 people, the geography
//      government statistics use;
//   2. the LSOA's decile in the English Indices of Deprivation 2025 (IMD) comes
//      from a table bundled with the site (src/data/imd2025-deciles.json, built
//      from MHCLG's File 1 by scripts/build-imd-deciles.py);
//   3. the full postcode is then dropped. Only the sector, the LSOA and the
//      decile are stored.
//
// A lookup that fails (postcodes.io down, slow) does not lose the response: it
// is saved without the area. A postcode postcodes.io says does not exist is sent
// back to be checked, as it is almost always a typo.

import deciles from '../../data/imd2025-deciles.json' with { type: 'json' };

export type AreaLookup =
  | { status: 'found'; lsoaCode: string; lsoaName: string | null; imdDecile: number | null }
  | { status: 'not-found' }
  | { status: 'error'; message: string };

const API = 'https://api.postcodes.io/postcodes/';
const TIMEOUT_MS = 3000;

export const imdDecile = (lsoaCode: string): number | null =>
  (deciles as Record<string, number>)[lsoaCode] ?? null;

export async function lookupArea(fullPostcode: string, fetchFn: typeof fetch = fetch): Promise<AreaLookup> {
  try {
    const res = await fetchFn(`${API}${encodeURIComponent(fullPostcode)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 404) return { status: 'not-found' };
    if (!res.ok) return { status: 'error', message: `postcodes.io ${res.status}` };
    const r = (await res.json())?.result ?? {};
    // postcodes.io v18+ names the 2021 LSOA `lsoa21` and also (currently) `lsoa`.
    const lsoaCode: unknown = r.codes?.lsoa21 ?? r.codes?.lsoa;
    const lsoaName: unknown = r.lsoa21 ?? r.lsoa;
    if (typeof lsoaCode !== 'string' || !/^E01\d{6}$/.test(lsoaCode)) {
      // Wales, Scotland, Northern Ireland, or no LSOA: no English IMD.
      return typeof lsoaCode === 'string'
        ? { status: 'found', lsoaCode, lsoaName: typeof lsoaName === 'string' ? lsoaName : null, imdDecile: null }
        : { status: 'error', message: 'no LSOA in the postcodes.io result' };
    }
    return { status: 'found', lsoaCode, lsoaName: typeof lsoaName === 'string' ? lsoaName : null, imdDecile: imdDecile(lsoaCode) };
  } catch (err) {
    return { status: 'error', message: err instanceof Error ? err.message : String(err) };
  }
}
