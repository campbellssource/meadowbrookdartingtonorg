// Firestore for survey responses: the record of truth, the sheet is a copy.
//
// Same database and identity as bookings and Gift Aid, via the booking store's
// getDb(). In PR previews that is the separate "preview" database.
//
// The interface is there so the submit-and-sync path can be tested against
// memory (test/pool-survey.test.ts) with the same semantics, including the lease
// that stops two syncs appending one row twice.

import { randomInt } from 'node:crypto';
import { Timestamp } from '@google-cloud/firestore';
import { getDb } from '../booking/store.ts';
import type { SurveyAnswers } from './validate.ts';

export interface SurveySheetSync {
  appended: boolean;
  appendedAt: Date | null;
  attempts: number;
  lastError: string | null;
}

export interface SurveyResponse {
  id: string;
  submittedAt: Date;
  answers: SurveyAnswers;
  sheet: SurveySheetSync;
}

export interface SurveyStore {
  create(r: SurveyResponse): Promise<void>;
  get(id: string): Promise<SurveyResponse | null>;
  /** Every response, for the results page. Hundreds, not millions. */
  listAll(): Promise<SurveyResponse[]>;
  /** Oldest first, so the sheet stays roughly in submission order. */
  listPending(limit: number): Promise<string[]>;
  /** False if another sync holds this response. */
  acquireLease(id: string, now: Date): Promise<boolean>;
  /** Writes the sync result and releases the lease. */
  setSync(id: string, sync: SurveySheetSync): Promise<void>;
}

export const LEASE_MS = 2 * 60_000;
export const COLLECTION = 'poolSurveyResponses';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** PS-7K2QX4. Crockford base32 and random, as with booking and Gift Aid references. */
export function newResponseId(): string {
  let out = 'PS-';
  for (let i = 0; i < 6; i += 1) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

export const newSync = (): SurveySheetSync => ({ appended: false, appendedAt: null, attempts: 0, lastError: null });

function revive<T>(value: unknown): T {
  if (value instanceof Timestamp) return value.toDate() as T;
  if (Array.isArray(value)) return value.map((v) => revive(v)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = revive(v);
    return out as T;
  }
  return value as T;
}

export const firestoreSurveyStore: SurveyStore = {
  async create(r) {
    const db = await getDb();
    await db.collection(COLLECTION).doc(r.id).create({ ...r, sheetPending: !r.sheet.appended });
  },

  async get(id) {
    const db = await getDb();
    const snap = await db.collection(COLLECTION).doc(id).get();
    return snap.exists ? revive<SurveyResponse>(snap.data()) : null;
  },

  async listAll() {
    const db = await getDb();
    const snap = await db.collection(COLLECTION).get();
    return snap.docs.map((d) => revive<SurveyResponse>(d.data()));
  },

  async listPending(limit) {
    const db = await getDb();
    // Equality only, ordered in memory: no composite index to create.
    const snap = await db.collection(COLLECTION).where('sheetPending', '==', true).limit(limit).get();
    return snap.docs
      .map((d) => ({ id: d.id, at: (d.get('submittedAt') as Timestamp | undefined)?.toMillis() ?? 0 }))
      .sort((a, b) => a.at - b.at)
      .map((d) => d.id);
  },

  async acquireLease(id, now) {
    const db = await getDb();
    const ref = db.collection(COLLECTION).doc(id);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return false;
      const held = snap.get('sheetLeaseUntil');
      if (held instanceof Timestamp && held.toMillis() > now.getTime()) return false;
      tx.update(ref, { sheetLeaseUntil: Timestamp.fromMillis(now.getTime() + LEASE_MS) });
      return true;
    });
  },

  async setSync(id, sync) {
    const db = await getDb();
    await db.collection(COLLECTION).doc(id).update({ sheet: sync, sheetPending: !sync.appended, sheetLeaseUntil: null });
  },
};
