// Copying survey responses into the working group's Google Sheet.
//
// The Gift Aid sync (lib/gift-aid/sheets.ts) is the pattern, cut down: survey
// rows are append-only, so there are no later cell updates to queue.
//
// - Firestore first. A sheet failure never loses a response; it stays
//   `sheetPending` and the next sync tries again.
// - No duplicates. The Sheets API has no idempotent append, so before appending,
//   the ID column is read; a row already there (an earlier attempt that appended
//   and then died) is not appended again. A short lease stops two syncs racing.
// - Two tabs: "Responses" (one row per response) and "People" (one row per
//   person). Each is checked and appended independently, People first, and a
//   response only counts as synced once both have it.
// - An empty tab gets its header row first, so a brand-new sheet needs no setup
//   beyond the two tabs existing.
//
// Auth: the runtime identity (Application Default Credentials), shared as Editor
// on the sheet -- the same arrangement as the leaflet sheet. Responses are
// anonymous, so unlike Gift Aid there are no home addresses to wall off behind a
// dedicated service account. POOL_SURVEY_SHEET_ID unset means sync is off.

import { GoogleAuth } from 'google-auth-library';
import { env } from '../booking/env.ts';
import { HEADERS, LAST_COLUMN, TAB, PEOPLE_HEADERS, PEOPLE_LAST_COLUMN, PEOPLE_TAB, responseRow, peopleRows } from './sheet-row.ts';
import type { SurveyStore, SurveySheetSync } from './store.ts';

const SCOPES = ['https://www.googleapis.com/auth/spreadsheets'];
const BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

export const surveySheetId = (): string | null => env('POOL_SURVEY_SHEET_ID') ?? null;

/** The calls sync needs; a seam so it can be tested without Google. */
export interface SurveySheetsApi {
  readIds(tab: string): Promise<string[]>;
  writeHeader(tab: string, headers: readonly string[], lastColumn: string): Promise<void>;
  append(tab: string, rows: string[][], lastColumn: string): Promise<{ updatedRange: string }>;
}

let auth: GoogleAuth | null = null;

async function call(path: string, init: RequestInit = {}): Promise<any> {
  auth ??= new GoogleAuth({ scopes: SCOPES });
  const token = await auth.getAccessToken();
  if (!token) throw new Error('Could not obtain a Google access token for the survey sheet');
  const res = await fetch(`${BASE}/${surveySheetId()}${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error(`Sheets ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

const range = (tab: string, r: string) => encodeURIComponent(`'${tab}'!${r}`);

export const googleSurveySheet: SurveySheetsApi = {
  async readIds(tab) {
    const data = await call(`/values/${range(tab, 'A:A')}?majorDimension=COLUMNS`);
    return (data.values?.[0] ?? []).map(String);
  },
  async writeHeader(tab, headers, lastColumn) {
    const qs = new URLSearchParams({ valueInputOption: 'RAW' });
    await call(`/values/${range(tab, `A1:${lastColumn}1`)}?${qs}`, {
      method: 'PUT', body: JSON.stringify({ majorDimension: 'ROWS', values: [[...headers]] }),
    });
  },
  async append(tab, rows, lastColumn) {
    // OVERWRITE: write into the first empty rows, never insert, so anything
    // the group has added to the right of the data never shifts.
    const qs = new URLSearchParams({ valueInputOption: 'USER_ENTERED', insertDataOption: 'OVERWRITE' });
    const data = await call(`/values/${range(tab, `A:${lastColumn}`)}:append?${qs}`, {
      method: 'POST', body: JSON.stringify({ majorDimension: 'ROWS', values: rows }),
    });
    return { updatedRange: String(data.updates?.updatedRange ?? '') };
  },
};

/** Puts rows on one tab unless that tab already has this response's ID. */
async function ensureRows(api: SurveySheetsApi, tab: string, headers: readonly string[], lastColumn: string, id: string, rows: string[][]) {
  if (rows.length === 0) return;
  const ids = await api.readIds(tab);
  if (ids.length === 0) await api.writeHeader(tab, headers, lastColumn);
  if (ids.slice(1).includes(id)) return;
  const { updatedRange } = await api.append(tab, rows, lastColumn);
  if (!new RegExp(`!A\\d+:${lastColumn}\\d+$`).test(updatedRange)) {
    // Written, so not written again; but somewhere unexpected. Logged for a person.
    console.error('pool-survey/sheets: append landed somewhere unexpected', { id, tab, updatedRange });
  }
}

export type SyncOutcome = 'synced' | 'failed' | 'disabled' | 'missing' | 'busy' | 'nothing-to-do';

/** Brings one response into the sheet. Never throws. */
export async function syncResponse(store: SurveyStore, api: SurveySheetsApi, id: string, now = new Date()): Promise<SyncOutcome> {
  if (!surveySheetId()) return 'disabled';
  try {
    if (!(await store.acquireLease(id, now))) return (await store.get(id)) ? 'busy' : 'missing';
    const r = await store.get(id);
    if (!r) return 'missing';
    if (r.sheet.appended) {
      await store.setSync(id, r.sheet);
      return 'nothing-to-do';
    }
    let next: SurveySheetSync;
    try {
      await ensureRows(api, PEOPLE_TAB, PEOPLE_HEADERS, PEOPLE_LAST_COLUMN, r.id, peopleRows(r.id, r.submittedAt, r.answers));
      await ensureRows(api, TAB, HEADERS, LAST_COLUMN, r.id, [responseRow(r.id, r.submittedAt, r.answers)]);
      next = { ...r.sheet, appended: true, appendedAt: now, lastError: null };
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
      console.error('pool-survey/sheets: sync failed', { id, message });
      next = { ...r.sheet, attempts: r.sheet.attempts + 1, lastError: message };
    }
    await store.setSync(id, next);
    return next.appended ? 'synced' : 'failed';
  } catch (err) {
    console.error('pool-survey/sheets: could not sync', { id, err: err instanceof Error ? err.message : String(err) });
    return 'failed';
  }
}

export interface SyncReport { synced: number; failed: number; disabled: boolean }

/** Sends anything still pending, one at a time. Called hourly and after each submission. */
export async function syncPending(store: SurveyStore, api: SurveySheetsApi, limit = 50): Promise<SyncReport> {
  if (!surveySheetId()) return { synced: 0, failed: 0, disabled: true };
  let synced = 0;
  let failed = 0;
  for (const id of await store.listPending(limit)) {
    const outcome = await syncResponse(store, api, id);
    if (outcome === 'synced') synced += 1;
    else if (outcome === 'failed') failed += 1;
  }
  return { synced, failed, disabled: false };
}

/** Test seam. */
export function resetSurveySheetsAuth(): void { auth = null; }
