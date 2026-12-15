// Firestore for the fire alarm test log. Same database and identity as bookings,
// through `getDb()`.
//
//   fireAlarmTests/{id}   every test, written before the sheet. A Sheets outage or
//                         a lost permission never loses a test: the row is kept
//                         here with `sheetAppended: false` and the daily job
//                         retries it. `sheetClaimUntil` is a lease: whoever
//                         holds it (the submit request, or the daily job) is the
//                         only one appending that test, across every instance.
//   fireTestLinks/{jti}   one per emailed link, consumed in a transaction so the
//                         link works exactly once.
//   fireTestState/overdue when the overdue check started watching and when it
//                         last emailed.

import { Timestamp } from '@google-cloud/firestore';
import { getDb } from '../booking/store.ts';
import type { FireTest } from './log.ts';

const TESTS = 'fireAlarmTests';
const LINKS = 'fireTestLinks';

interface StoredTest extends Omit<FireTest, 'at'> {
  at: Timestamp;
  sheetAppended: boolean;
  sheetError: string | null;
  sheetAttempts: number;
  sheetClaimUntil: Timestamp | null;
}

/**
 * How long one caller owns a test's sheet append. Long enough for a slow Sheets
 * call; the daily job only looks once a day, so a crashed holder costs a day at most.
 */
export const SHEET_LEASE_MS = 10 * 60_000;

/**
 * Saves a new test, already claimed by the request that is about to append it,
 * so the daily job cannot pick it up and append it a second time meanwhile.
 */
export async function saveTest(t: FireTest): Promise<void> {
  const db = await getDb();
  // create(), not set(): an ID collision must fail loudly rather than overwrite a test.
  await db.collection(TESTS).doc(t.id).create({
    ...t, at: Timestamp.fromDate(t.at),
    sheetAppended: false, sheetError: null, sheetAttempts: 0,
    sheetClaimUntil: Timestamp.fromMillis(Date.now() + SHEET_LEASE_MS),
  } satisfies StoredTest);
}

/**
 * Takes the sheet-append lease for one test. False if it is already in the sheet
 * or someone else holds an unexpired lease. A transaction, so two instances
 * cannot both win.
 */
export async function claimSheetSync(id: string, now = new Date()): Promise<boolean> {
  const db = await getDb();
  const ref = db.collection(TESTS).doc(id);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.data() as StoredTest | undefined;
    if (!d || d.sheetAppended) return false;
    if (d.sheetClaimUntil && d.sheetClaimUntil.toMillis() > now.getTime()) return false;
    tx.update(ref, { sheetClaimUntil: Timestamp.fromMillis(now.getTime() + SHEET_LEASE_MS) });
    return true;
  });
}

export async function markSheet(id: string, ok: boolean, error: string | null = null): Promise<void> {
  const db = await getDb();
  const ref = db.collection(TESTS).doc(id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const attempts = ((snap.data() as StoredTest | undefined)?.sheetAttempts ?? 0) + 1;
    // Releases the lease either way: a failed test is free for the next retry.
    tx.update(ref, {
      sheetAppended: ok, sheetError: error ? error.slice(0, 300) : null,
      sheetAttempts: attempts, sheetClaimUntil: null,
    });
  });
}

const fromStored = (s: StoredTest): FireTest => ({ ...s, at: s.at.toDate() });

/** Recent tests, newest first. Enough for "last 5" and for "next due" over 8 call points. */
export async function recentTests(limit = 60): Promise<FireTest[]> {
  const db = await getDb();
  const snap = await db.collection(TESTS).orderBy('at', 'desc').limit(limit).get();
  return snap.docs.map((d) => fromStored(d.data() as StoredTest));
}

/**
 * When each call point was last tested, over the whole log, not just the recent
 * window: "next due" must not forget a point because it has not been tested in a
 * long while. One equality query per point (no composite index needed), reading
 * only the two fields it uses. A point never tested is simply absent.
 */
export async function lastTestedByCallPoint(nos: string[]): Promise<{ callPointNo: string; at: Date }[]> {
  const db = await getDb();
  const out = await Promise.all(nos.map(async (no) => {
    const snap = await db.collection(TESTS).where('callPointNo', '==', no).select('at').get();
    let latest: Date | null = null;
    for (const d of snap.docs) {
      const at = (d.get('at') as Timestamp | undefined)?.toDate();
      if (at && (!latest || at > latest)) latest = at;
    }
    return latest ? { callPointNo: no, at: latest } : null;
  }));
  return out.filter((x): x is { callPointNo: string; at: Date } => x !== null);
}

/** Tests not yet in the sheet, oldest first. */
export async function unsyncedTests(limit = 50): Promise<FireTest[]> {
  const db = await getDb();
  const snap = await db.collection(TESTS).where('sheetAppended', '==', false).limit(limit).get();
  return snap.docs.map((d) => fromStored(d.data() as StoredTest))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

// --- Links ----------------------------------------------------------------

export async function recordLink(jti: string, email: string, expires: Date): Promise<void> {
  const db = await getDb();
  await db.collection(LINKS).doc(jti).set({
    email, issuedAt: Timestamp.now(), usedAt: null,
    // TTL policy on this field tidies spent links away.
    expiresAt: Timestamp.fromDate(new Date(expires.getTime() + 86_400_000)),
  });
}

/**
 * Spends a link. True exactly once per issued link; false if unknown or already
 * used. Read and write are one transaction, so two clicks cannot both win.
 */
export async function consumeLink(jti: string, email: string): Promise<boolean> {
  const db = await getDb();
  const ref = db.collection(LINKS).doc(jti);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const rec = snap.data() as { email: string; usedAt: Timestamp | null };
    if (rec.usedAt || rec.email !== email) return false;
    tx.update(ref, { usedAt: Timestamp.now() });
    return true;
  });
}

// --- Overdue state --------------------------------------------------------

export interface OverdueState { watchingSince: Date; lastEmailAt: Date | null }

/** Creates the state on first call, so "watching since" is the first run of the job. */
export async function overdueState(now = new Date()): Promise<OverdueState> {
  const db = await getDb();
  const ref = db.collection('fireTestState').doc('overdue');
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      tx.set(ref, { watchingSince: Timestamp.fromDate(now), lastEmailAt: null });
      return { watchingSince: now, lastEmailAt: null };
    }
    const d = snap.data() as { watchingSince: Timestamp; lastEmailAt: Timestamp | null };
    return { watchingSince: d.watchingSince.toDate(), lastEmailAt: d.lastEmailAt?.toDate() ?? null };
  });
}

const sameInstant = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/** How long one run owns the overdue send. A crashed run frees it this soon. */
export const OVERDUE_LEASE_MS = 15 * 60_000;

/**
 * Takes a short lease on sending the overdue email. Granted only if `lastEmailAt`
 * is still `seen` (what the caller decided from) and nobody else holds an
 * unexpired lease, so two overlapping runs cannot both send. `lastEmailAt` itself
 * is only moved by `markOverdueEmailed`, after a successful send: a run that dies
 * mid-send leaves it untouched, and the next run retries once the lease expires.
 */
export async function claimOverdueEmail(seen: Date | null, now: Date): Promise<boolean> {
  const db = await getDb();
  const ref = db.collection('fireTestState').doc('overdue');
  return db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data() ?? {};
    const last = (d.lastEmailAt as Timestamp | null | undefined)?.toDate() ?? null;
    const until = (d.sendingUntil as Timestamp | null | undefined)?.toMillis() ?? 0;
    if (!sameInstant(last, seen) || until > now.getTime()) return false;
    tx.set(ref, { sendingUntil: Timestamp.fromMillis(now.getTime() + OVERDUE_LEASE_MS) }, { merge: true });
    return true;
  });
}

/** After a successful send: records it and frees the lease. */
export async function markOverdueEmailed(at: Date): Promise<void> {
  const db = await getDb();
  await db.collection('fireTestState').doc('overdue')
    .set({ lastEmailAt: Timestamp.fromDate(at), sendingUntil: null }, { merge: true });
}

/** After a failed send: frees the lease so the next run can try. */
export async function releaseOverdueEmail(): Promise<void> {
  const db = await getDb();
  await db.collection('fireTestState').doc('overdue').set({ sendingUntil: null }, { merge: true });
}

// --- Rota reminder state ----------------------------------------------------
//
// fireTestState/rota: `remindedFor` is the Friday (yyyy-mm-dd) last reminded
// about, set only after the emails have gone; `sendingUntil` is a short lease,
// as for the overdue email, so two overlapping runs cannot both send.

const ROTA_DOC = () => getDb().then((db) => ({ db, ref: db.collection('fireTestState').doc('rota') }));

/** False if this Friday was already reminded about, or another run is sending. */
export async function claimRotaReminder(fridayKey: string, now: Date): Promise<boolean> {
  const { db, ref } = await ROTA_DOC();
  return db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data() ?? {};
    const until = (d.sendingUntil as Timestamp | null | undefined)?.toMillis() ?? 0;
    if (d.remindedFor === fridayKey || until > now.getTime()) return false;
    tx.set(ref, { sendingUntil: Timestamp.fromMillis(now.getTime() + OVERDUE_LEASE_MS) }, { merge: true });
    return true;
  });
}

/** After the reminders have gone: records the Friday and frees the lease. */
export async function markRotaReminded(fridayKey: string): Promise<void> {
  const { ref } = await ROTA_DOC();
  await ref.set({ remindedFor: fridayKey, remindedAt: Timestamp.now(), sendingUntil: null }, { merge: true });
}

/** After every send failed: frees the lease so a later run can try. */
export async function releaseRotaReminder(): Promise<void> {
  const { ref } = await ROTA_DOC();
  await ref.set({ sendingUntil: null }, { merge: true });
}
