// The fire alarm test sheet: the readable log (Responses), the external allowlist
// (Testers) and the few settings that must not live in this repo (Settings --
// the panel code above all).
//
// Referenced by FIRE_TEST_SHEET_ID only, never by name or path, so moving it
// within Drive changes nothing. Production reaches it by impersonating a
// dedicated service account that is a member of the Health and Safety shared
// drive; PR previews use their runtime identity, which is shared on the test copy
// only. Same shape as the Gift Aid sheet (`lib/gift-aid/sheets.ts`).

import { GoogleAuth, Impersonated } from 'google-auth-library';
import { env } from '../booking/env.ts';
import { cached } from '../booking/cache.ts';
import type { Tester } from './auth.ts';
import { ID_COLUMN, LAST_COLUMN } from './log.ts';
import type { RotaEntry } from './log.ts';

const SCOPES = ['https://www.googleapis.com/auth/spreadsheets'];
const BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

/** Testers and Settings are read on every request; this caps it (spec: ≤ 5 min). */
export const SHEET_CACHE_MS = 5 * 60_000;

export const TABS = { responses: 'Responses', testers: 'Testers', settings: 'Settings', rota: 'Rota' } as const;

export const sheetId = (): string | null => env('FIRE_TEST_SHEET_ID') ?? null;

type Client = { getAccessToken(): Promise<string | null | { token?: string | null }> };
let client: Client | null = null;

async function getClient(): Promise<Client> {
  if (client) return client;
  const target = env('FIRE_TEST_SHEETS_IMPERSONATE_SA');
  if (!target) {
    // Local dev (your own ADC) and PR previews (site-preview-runtime, shared on
    // the test sheet). Production always sets the variable; the deploy test checks.
    client = new GoogleAuth({ scopes: SCOPES });
    return client;
  }
  const sourceClient = await new GoogleAuth({
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
  }).getClient();
  client = new Impersonated({ sourceClient, targetPrincipal: target, lifetime: 3600, delegates: [], targetScopes: SCOPES });
  return client;
}

/**
 * The longest any one Sheets step (token, then request) may take. The sheet is
 * the readable copy, never the record: a stalled Sheets must fail fast so the
 * tester's save and the H&S fault email are not held up behind it.
 */
export const SHEETS_TIMEOUT_MS = 8000;

export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

async function call(path: string, init: RequestInit = {}): Promise<any> {
  const id = sheetId();
  if (!id) throw new Error('FIRE_TEST_SHEET_ID is not set');
  const raw = await withTimeout(
    getClient().then((c) => c.getAccessToken()), SHEETS_TIMEOUT_MS, 'Sheets sign-in',
  );
  const token = typeof raw === 'string' ? raw : raw?.token;
  if (!token) throw new Error('Could not obtain a Google access token for the fire test sheet');
  const res = await fetch(`${BASE}/${id}${path}`, {
    ...init,
    signal: AbortSignal.timeout(SHEETS_TIMEOUT_MS),
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error(`Sheets ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

const range = (tab: string, ref: string): string => encodeURIComponent(`'${tab}'!${ref}`);

async function readValues(tab: string, ref: string): Promise<string[][]> {
  const data = await call(`/values/${range(tab, ref)}?valueRenderOption=FORMATTED_VALUE`);
  return (data.values ?? []).map((r: unknown[]) => r.map((c) => String(c ?? '')));
}

// --- Parsing (pure, tested) ---------------------------------------------

const truthy = (v: string | undefined): boolean =>
  ['true', 'yes', 'y', '1', '✓'].includes(String(v ?? '').trim().toLowerCase());

/** Rows under the header `Email, Name, Organisation, Active`. Blank emails are skipped. */
export function parseTesters(rows: string[][]): Tester[] {
  return rows.slice(1)
    .map((r) => ({
      email: (r[0] ?? '').trim().toLowerCase(),
      name: (r[1] ?? '').trim(),
      organisation: (r[2] ?? '').trim(),
      active: truthy(r[3]),
    }))
    .filter((t) => t.email.includes('@'));
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Rows under the header `Name, Email or Chat, Organisation, Call points, Active`.
 * The word "Chat" in place of an address posts to the Facilities Chat space.
 * Call points: numbers separated by commas or spaces ("16, 21"), or "All";
 * blank also means all. Rows with neither are skipped. Active blank
 * counts as active, so a new row works without ticking anything.
 */
export function parseRota(rows: string[][]): RotaEntry[] {
  return rows.slice(1)
    .map((r) => {
      const cps = (r[3] ?? '').trim();
      const active = (r[4] ?? '').trim();
      const contact = (r[1] ?? '').trim().toLowerCase();
      const channel = /^(google )?chat$/.test(contact) ? 'chat' as const : 'email' as const;
      return {
        name: (r[0] ?? '').trim(),
        channel,
        email: channel === 'chat' ? '' : contact,
        organisation: (r[2] ?? '').trim(),
        callPoints: !cps || /^all$/i.test(cps) ? 'all' as const
          : cps.split(/[\s,;\/&]+|\band\b/i).map((x) => x.trim()).filter((x) => /^\d+$/.test(x)),
        active: active === '' || truthy(active),
      };
    })
    .filter((e) => e.channel === 'chat' || EMAIL_RE.test(e.email));
}

export interface FireSettings {
  /** Shown only to a valid session. Null if the cell is empty. */
  panelCode: string | null;
  alertEmail: string;
  /** Days after a missed Friday before H&S is emailed. */
  overdueAlertDays: number;
}

export const DEFAULT_ALERT_EMAIL = 'healthandsafety@meadowbrookdartington.org';
export const DEFAULT_OVERDUE_ALERT_DAYS = 2;

/** Key/value rows under a `Key, Value` header. Unknown keys are ignored. */
export function parseSettings(rows: string[][]): FireSettings {
  const map = new Map(rows.slice(1).map((r) => [(r[0] ?? '').trim().toLowerCase(), (r[1] ?? '').trim()]));
  const days = Number.parseInt(map.get('overdue_alert_days') ?? '', 10);
  const alert = map.get('alert_email') ?? '';
  return {
    panelCode: map.get('panel_code') || null,
    alertEmail: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alert) ? alert : DEFAULT_ALERT_EMAIL,
    overdueAlertDays: Number.isFinite(days) && days > 0 ? days : DEFAULT_OVERDUE_ALERT_DAYS,
  };
}

// --- Reads --------------------------------------------------------------

export function getRota(): Promise<RotaEntry[]> {
  return cached('firetest|rota', SHEET_CACHE_MS, async () => parseRota(await readValues(TABS.rota, 'A1:E')));
}

export function getTesters(): Promise<Tester[]> {
  return cached('firetest|testers', SHEET_CACHE_MS, async () => parseTesters(await readValues(TABS.testers, 'A1:D')));
}

export function getSettings(): Promise<FireSettings> {
  return cached('firetest|settings', SHEET_CACHE_MS, async () => parseSettings(await readValues(TABS.settings, 'A1:B')));
}

// --- Append -------------------------------------------------------------

/**
 * Appends one test, unless a row with its Test ID is already there.
 *
 * The Sheets API has no idempotent append; a retry after "appended, then failed
 * to say so" would log the same test twice. So the ID column is read first.
 */
export async function appendResponse(id: string, row: string[]): Promise<'appended' | 'already-there'> {
  const ids = await readValues(TABS.responses, `${ID_COLUMN}1:${ID_COLUMN}`);
  if (ids.some((r) => r[0] === id)) return 'already-there';
  // OVERWRITE fills the next empty row, which keeps the column's own formatting
  // (Timestamp as a date). INSERT_ROWS inserted a new row that copied the row
  // above, so the first test after an empty log came out bold, tan and with the
  // date as a bare number, like the header. Same as Gift Aid's append.
  const qs = new URLSearchParams({ valueInputOption: 'USER_ENTERED', insertDataOption: 'OVERWRITE' });
  await call(`/values/${range(TABS.responses, `A1:${LAST_COLUMN}1`)}:append?${qs}`, {
    method: 'POST', body: JSON.stringify({ majorDimension: 'ROWS', values: [row] }),
  });
  return 'appended';
}

/** Test seam. */
export function resetSheetAuth(): void { client = null; }
