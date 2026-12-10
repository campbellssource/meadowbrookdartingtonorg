import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { postcodeSector, validate, cleanText } from '../src/lib/pool-survey/validate.ts';
import { HEADERS, responseRow, text, LAST_COLUMN, columnLetter } from '../src/lib/pool-survey/sheet-row.ts';
import { syncResponse, syncPending } from '../src/lib/pool-survey/sheets.ts';
import type { SurveySheetsApi } from '../src/lib/pool-survey/sheets.ts';
import type { SurveyStore, SurveyResponse } from '../src/lib/pool-survey/store.ts';
import { LEASE_MS, newSync } from '../src/lib/pool-survey/store.ts';
import { handle } from '../src/pages/api/pool-survey.ts';

// The pool survey. What matters: the full postcode is never kept, skipped
// questions leave nothing behind, a row reaches the sheet exactly once, and
// nothing a respondent types can run as a formula in the group's sheet.

const LONG_AGO = Date.now() - 60_000;

const full = (over: Record<string, unknown> = {}) => ({
  postcode: 'TQ9 6EJ', ageGroup: '35–44', hasChildren: 'Yes',
  children: { under5: '0', age5to8: '2', age9to12: '1', age13to17: '0' },
  visitsMeadowbrook: 'Yes', visitFrequency: 'Once a week', facilities: ['Playground', 'Bike Track'],
  swimPlaces: ['Local indoor swimming pool', 'River'], poolNames: 'Quayside',
  swimFrequency: 'Once a week', travelDistance: '6–10 miles',
  wouldUse: 'Yes, definitely', household: ['Me', 'Children aged 5–8'], householdFrequency: 'Twice a week',
  purposes: ["Children's swimming lessons"], barriers: ['Price'], comments: 'Bring it back!',
  source: 'PTFA', startedAt: String(LONG_AGO),
  ...over,
});

describe('postcode: only the sector is kept', () => {
  for (const [input, sector] of [
    ['TQ9 6EJ', 'TQ9 6'], ['tq96ej', 'TQ9 6'], ['TQ9 6', 'TQ9 6'], ['tq96', 'TQ9 6'],
    ['TQ10 9AB', 'TQ10 9'], ['PL21 0XX', 'PL21 0'], ['  tq9  6ej ', 'TQ9 6'], ['EC1A 1BB', 'EC1A 1'],
  ] as const) {
    test(`${input} -> ${sector}`, () => assert.equal(postcodeSector(input)?.sector, sector));
  }
  for (const bad of ['TQ9', '', 'hello', '12345', 'TQ9 EJ']) {
    test(`rejects "${bad}"`, () => assert.equal(postcodeSector(bad), null));
  }
  test('district is kept alongside, for mapping', () => assert.equal(postcodeSector('TQ9 6EJ')?.district, 'TQ9'));
});

describe('validation and skip logic', () => {
  test('a complete response is accepted, with the likely-regular flag', () => {
    const r = validate(full());
    assert.ok(r.ok);
    assert.equal(r.answers.postcodeSector, 'TQ9 6');
    assert.ok(!JSON.stringify(r.answers).includes('6EJ'), 'the full postcode must not be stored anywhere');
    assert.equal(r.answers.likelyRegular, true);
    assert.equal(r.answers.source, 'ptfa');
    assert.deepEqual(r.answers.children, { under5: 0, age5to8: 2, age9to12: 1, age13to17: 0 });
  });

  test('not visiting Meadowbrook drops the visit answers', () => {
    const r = validate(full({ visitsMeadowbrook: 'No' }));
    assert.ok(r.ok);
    assert.equal(r.answers.visitFrequency, null);
    assert.deepEqual(r.answers.facilities, []);
  });

  test("not swimming drops frequency and distance, and isn't required to give them", () => {
    const r = validate(full({ swimPlaces: ["I don't currently swim"], swimFrequency: undefined, travelDistance: undefined }));
    assert.ok(r.ok);
    assert.equal(r.answers.swimFrequency, null);
    assert.equal(r.answers.travelDistance, null);
    assert.equal(r.answers.poolNames, null);
  });

  test("\"I don't swim\" plus a place keeps the place", () => {
    const r = validate(full({ swimPlaces: ["I don't currently swim", 'Sea'] }));
    assert.ok(r.ok);
    assert.deepEqual(r.answers.swimPlaces, ['Sea']);
  });

  test('no one in the household drops frequency and purposes', () => {
    const r = validate(full({ wouldUse: 'Definitely not', household: ['No one in my household'], householdFrequency: undefined }));
    assert.ok(r.ok);
    assert.equal(r.answers.householdFrequency, null);
    assert.deepEqual(r.answers.purposes, []);
    assert.equal(r.answers.likelyRegular, false);
  });

  test('empty child counts are 0 (the inputs start empty)', () => {
    const r = validate(full({ children: { under5: '', age5to8: '1' } }));
    assert.ok(r.ok);
    assert.deepEqual(r.answers.children, { under5: 0, age5to8: 1, age9to12: 0, age13to17: 0 });
  });

  test('no children drops the counts', () => {
    const r = validate(full({ hasChildren: 'No' }));
    assert.ok(r.ok);
    assert.equal(r.answers.children, null);
  });

  test('missing required answers are named', () => {
    const r = validate({ startedAt: String(LONG_AGO) });
    assert.ok(!r.ok && 'errors' in r);
    for (const k of ['postcode', 'ageGroup', 'hasChildren', 'visitsMeadowbrook', 'swimPlaces', 'wouldUse', 'household']) {
      assert.ok(k in r.errors, `${k} should be required`);
    }
  });

  test('a follow-up becomes required once its question is answered yes', () => {
    const r = validate(full({ visitFrequency: undefined }));
    assert.ok(!r.ok && 'errors' in r && 'visitFrequency' in r.errors);
  });

  test('unknown options are ignored, not stored', () => {
    const r = validate(full({ facilities: ['Playground', '<script>'], ageGroup: '35–44' }));
    assert.ok(r.ok);
    assert.deepEqual(r.answers.facilities, ['Playground']);
  });

  test('bots: honeypot, or too quick', () => {
    assert.deepEqual(validate(full({ website: 'http://spam' })), { ok: false, bot: true });
    assert.deepEqual(validate(full({ startedAt: String(Date.now()) })), { ok: false, bot: true });
  });

  test('free text is trimmed, capped and stripped of control characters', () => {
    assert.equal(cleanText('  hi\u0000 there ', 100), 'hi there');
    assert.equal(cleanText('x'.repeat(50), 10), 'x'.repeat(10));
    assert.equal(cleanText('   ', 10), null);
  });
});

describe('the sheet row', () => {
  test('headers are pinned (columns are referred to by letter in the sheet)', () => {
    assert.equal(HEADERS[0], 'Response ID');
    assert.equal(HEADERS.length, 30);
    assert.equal(LAST_COLUMN, 'AD');
    assert.equal(columnLetter(26), 'Z');
    assert.equal(columnLetter(27), 'AA');
  });

  test('one cell per header', () => {
    const r = validate(full());
    assert.ok(r.ok);
    assert.equal(responseRow('PS-ABC123', new Date(), r.answers).length, HEADERS.length);
  });

  test('free text cannot be a formula', () => {
    const r = validate(full({ comments: '=IMPORTXML("http://x","//a")', poolNames: '+1' }));
    assert.ok(r.ok);
    const row = responseRow('PS-ABC123', new Date(), r.answers);
    assert.equal(row[HEADERS.indexOf('Anything else')], `'=IMPORTXML("http://x","//a")`);
    assert.equal(row[HEADERS.indexOf('Pools named')], "'+1");
    assert.equal(text(null), '');
  });

  test('submitted time is London time', () => {
    const r = validate(full());
    assert.ok(r.ok);
    const row = responseRow('PS-ABC123', new Date('2026-07-01T11:30:00Z'), r.answers);
    assert.equal(row[1], '2026-07-01 12:30');
  });
});

// ---- Store and sheet doubles ----

function memoryStore(): SurveyStore & { rows: Map<string, SurveyResponse> } {
  const rows = new Map<string, SurveyResponse>();
  const leases = new Map<string, number>();
  return {
    rows,
    async create(r) { if (rows.has(r.id)) throw new Error('exists'); rows.set(r.id, structuredClone(r)); },
    async get(id) { const r = rows.get(id); return r ? structuredClone(r) : null; },
    async listAll() { return [...rows.values()].map((r) => structuredClone(r)); },
    async listPending(limit) { return [...rows.values()].filter((r) => !r.sheet.appended).slice(0, limit).map((r) => r.id); },
    async acquireLease(id, now) {
      if (!rows.has(id)) return false;
      if ((leases.get(id) ?? 0) > now.getTime()) return false;
      leases.set(id, now.getTime() + LEASE_MS);
      return true;
    },
    async setSync(id, sync) { const r = rows.get(id); if (r) r.sheet = structuredClone(sync); leases.delete(id); },
  };
}

function fakeSheet(opts: { fail?: boolean } = {}): SurveySheetsApi & { cells: string[][]; appends: number } {
  const sheet = {
    cells: [] as string[][],
    appends: 0,
    async readIds() { if (opts.fail) throw new Error('Sheets 403'); return sheet.cells.map((r) => r[0]); },
    async writeHeader() { sheet.cells.push([...HEADERS]); },
    async append(row: string[]) {
      sheet.appends += 1;
      sheet.cells.push(row);
      return { updatedRange: `'Responses'!A${sheet.cells.length}:${LAST_COLUMN}${sheet.cells.length}` };
    },
  };
  return sheet;
}

const answers = () => { const r = validate(full()); assert.ok(r.ok); return r.answers; };

describe('sync to the sheet', () => {
  beforeEach(() => { process.env.POOL_SURVEY_SHEET_ID = 'test-sheet'; });
  afterEach(() => { delete process.env.POOL_SURVEY_SHEET_ID; });

  test('writes the header on an empty tab, then the row', async () => {
    const store = memoryStore();
    const sheet = fakeSheet();
    await store.create({ id: 'PS-AAAAAA', submittedAt: new Date(), answers: answers(), sheet: newSync() });
    assert.equal(await syncResponse(store, sheet, 'PS-AAAAAA'), 'synced');
    assert.deepEqual(sheet.cells[0], [...HEADERS]);
    assert.equal(sheet.cells[1][0], 'PS-AAAAAA');
    assert.equal(store.rows.get('PS-AAAAAA')!.sheet.appended, true);
  });

  test('a row already in the sheet is not appended again', async () => {
    const store = memoryStore();
    const sheet = fakeSheet();
    sheet.cells.push([...HEADERS], ['PS-BBBBBB']); // appended last time, then crashed before saying so
    await store.create({ id: 'PS-BBBBBB', submittedAt: new Date(), answers: answers(), sheet: newSync() });
    assert.equal(await syncResponse(store, sheet, 'PS-BBBBBB'), 'synced');
    assert.equal(sheet.appends, 0);
  });

  test('a sheet failure keeps the response and records the error', async () => {
    const store = memoryStore();
    await store.create({ id: 'PS-CCCCCC', submittedAt: new Date(), answers: answers(), sheet: newSync() });
    assert.equal(await syncResponse(store, fakeSheet({ fail: true }), 'PS-CCCCCC'), 'failed');
    const r = store.rows.get('PS-CCCCCC')!;
    assert.equal(r.sheet.appended, false);
    assert.equal(r.sheet.attempts, 1);
    assert.match(r.sheet.lastError ?? '', /403/);
    // ...and the next sync sends it.
    const sheet = fakeSheet();
    assert.deepEqual(await syncPending(store, sheet), { synced: 1, failed: 0, disabled: false });
    assert.equal(sheet.appends, 1);
  });

  test('a held lease means another sync is doing it', async () => {
    const store = memoryStore();
    await store.create({ id: 'PS-DDDDDD', submittedAt: new Date(), answers: answers(), sheet: newSync() });
    await store.acquireLease('PS-DDDDDD', new Date());
    assert.equal(await syncResponse(store, fakeSheet(), 'PS-DDDDDD'), 'busy');
  });

  test('no sheet configured: nothing is attempted', async () => {
    delete process.env.POOL_SURVEY_SHEET_ID;
    const store = memoryStore();
    const sheet = fakeSheet();
    await store.create({ id: 'PS-EEEEEE', submittedAt: new Date(), answers: answers(), sheet: newSync() });
    assert.equal(await syncResponse(store, sheet, 'PS-EEEEEE'), 'disabled');
    assert.equal(sheet.appends, 0);
  });
});

describe('POST /api/pool-survey', () => {
  beforeEach(() => { process.env.POOL_SURVEY_SHEET_ID = 'test-sheet'; });
  afterEach(() => { delete process.env.POOL_SURVEY_SHEET_ID; });

  const post = (body: unknown, store: SurveyStore, sheet: SurveySheetsApi) => handle(
    new Request('https://meadowbrookdartington.org/api/pool-survey', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), undefined, store, sheet);

  test('saves, copies to the sheet, and says ok', async () => {
    const store = memoryStore();
    const sheet = fakeSheet();
    const res = await post(full(), store, sheet);
    assert.equal(res.status, 200);
    assert.equal(store.rows.size, 1);
    assert.equal(sheet.appends, 1);
  });

  test('still says ok when the sheet is down; the response waits in the store', async () => {
    const store = memoryStore();
    const res = await post(full(), store, fakeSheet({ fail: true }));
    assert.equal(res.status, 200);
    assert.equal([...store.rows.values()][0].sheet.appended, false);
  });

  test('a successful sync sweeps up earlier failures', async () => {
    const store = memoryStore();
    await post(full(), store, fakeSheet({ fail: true }));
    const sheet = fakeSheet();
    await post(full(), store, sheet);
    assert.equal(sheet.appends, 2);
  });

  test('invalid answers come back as field errors, and nothing is stored', async () => {
    const store = memoryStore();
    const res = await post({ startedAt: String(LONG_AGO) }, store, fakeSheet());
    assert.equal(res.status, 422);
    assert.ok((await res.json()).errors.postcode);
    assert.equal(store.rows.size, 0);
  });

  test('bots are told it worked, and nothing is stored', async () => {
    const store = memoryStore();
    const res = await post(full({ website: 'x' }), store, fakeSheet());
    assert.equal(res.status, 200);
    assert.equal(store.rows.size, 0);
  });

  test('a form post (no JavaScript) redirects to the thank-you page', async () => {
    const store = memoryStore();
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(full())) {
      if (Array.isArray(v)) v.forEach((x) => form.append(k, x));
      else if (k === 'children') for (const [c, n] of Object.entries(v as object)) form.append(`children[${c}]`, String(n));
      else form.append(k, String(v));
    }
    const res = await handle(new Request('https://meadowbrookdartington.org/api/pool-survey', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form,
    }), undefined, store, fakeSheet());
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/pool-survey/thank-you');
    assert.equal([...store.rows.values()][0].answers.children?.age5to8, 2);
  });
});

// ---- Results page ----

import { summarise } from '../src/lib/pool-survey/summary.ts';
import { lookupSector, locateSectors } from '../src/lib/pool-survey/geo.ts';
import type { GeoCache, Point } from '../src/lib/pool-survey/geo.ts';
import { sampleResponses } from '../src/lib/pool-survey/sample.ts';
import { isPoolSurveyAdmin, canSignIn, adminHome } from '../src/lib/booking/admin-auth.ts';
import { readFileSync } from 'node:fs';

const resp = (id: string, at: string, over: Record<string, unknown> = {}): SurveyResponse => {
  const r = validate(full(over));
  assert.ok(r.ok);
  return { id, submittedAt: new Date(at), answers: r.answers, sheet: newSync() };
};

describe('results summary', () => {
  const rs = [
    resp('PS-1', '2027-01-10T10:00:00Z'),
    resp('PS-2', '2027-01-20T10:00:00Z', { postcode: 'TQ9 5AB', visitsMeadowbrook: 'No', wouldUse: 'Possibly' }),
    resp('PS-3', '2027-02-10T10:00:00Z', { swimPlaces: ["I don't currently swim"], household: ['No one in my household'], wouldUse: 'Definitely not' }),
  ];

  test('headline counts', () => {
    const s = summarise(rs);
    assert.equal(s.total, 3);
    assert.equal(s.visitors, 2);
    assert.equal(s.wouldUse, 1);
    assert.equal(s.likelyRegular, 1);
    assert.equal(s.nonSwimmers, 1);
  });

  test('by sector, busiest first', () => {
    const s = summarise(rs);
    assert.deepEqual(s.sectors.map((x) => [x.sector, x.total, x.visitors]), [['TQ9 6', 2, 2], ['TQ9 5', 1, 0]]);
  });

  test('follow-up questions count only the people who were asked', () => {
    const s = summarise(rs);
    assert.equal(s.questions.find((q) => q.key === 'swimFrequency')!.of, 2);
    assert.equal(s.questions.find((q) => q.key === 'visitFrequency')!.of, 2);
  });

  test('date filter, in London days, inclusive', () => {
    assert.equal(summarise(rs, { to: '2027-01-31' }).total, 2);
    assert.equal(summarise(rs, { from: '2027-01-20', to: '2027-01-20' }).total, 1);
  });

  test('sample data is valid and plentiful', () => {
    const s = summarise(sampleResponses());
    assert.ok(s.total > 150);
    assert.ok(s.sectors.length > 8);
  });
});

describe('sector locations', () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  test('averages the sector\'s postcodes', async () => {
    const f = (async () => json({ result: [
      { postcode: 'TQ9 6AA', latitude: 50.4, longitude: -3.7 },
      { postcode: 'TQ9 6AB', latitude: 50.5, longitude: -3.8 },
      { postcode: 'TQ9 7ZZ', latitude: 99, longitude: 99 }, // a different sector
    ] })) as typeof fetch;
    const p = await lookupSector('TQ9 6', f);
    assert.ok(p && Math.abs(p.lat - 50.45) < 1e-9 && Math.abs(p.lng + 3.75) < 1e-9 && !p.approximate);
  });

  test('falls back to the district, marked approximate', async () => {
    const f = (async (url: string) => (String(url).includes('/outcodes/')
      ? json({ result: { latitude: 50.4, longitude: -3.6 } }) : json({ result: null }))) as typeof fetch;
    assert.deepEqual(await lookupSector('TQ9 9', f), { lat: 50.4, lng: -3.6, approximate: true });
  });

  test('cached sectors are not looked up again; failures are left off', async () => {
    const stored = new Map<string, Point>([['TQ9 6', { lat: 1, lng: 2, approximate: false }]]);
    const cache: GeoCache = { async get(s) { return new Map(s.filter((x) => stored.has(x)).map((x) => [x, stored.get(x)!])); }, async put(s, p) { stored.set(s, p); } };
    let calls = 0;
    const f = (async () => { calls += 1; throw new Error('offline'); }) as typeof fetch;
    const out = await locateSectors(['TQ9 6', 'TQ9 5'], cache, f);
    assert.deepEqual([...out.keys()], ['TQ9 6']);
    assert.equal(calls, 2); // TQ9 5: sector, then district; TQ9 6 never asked
  });
});

describe('who can see the results', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env.BOOKING_ADMIN_EMAILS = 'bookings@meadowbrookdartington.org';
    process.env.GIFT_AID_ADMIN_EMAILS = 'treasurer@meadowbrookdartington.org';
    process.env.POOL_SURVEY_ADMIN_EMAILS = 'pool.group@example.com';
  });
  afterEach(() => { for (const k of ['BOOKING_ADMIN_EMAILS', 'GIFT_AID_ADMIN_EMAILS', 'POOL_SURVEY_ADMIN_EMAILS']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

  test('the pool group, and the other admin lists; nobody else', () => {
    for (const e of ['pool.group@example.com', 'bookings@meadowbrookdartington.org', 'treasurer@meadowbrookdartington.org']) {
      assert.ok(isPoolSurveyAdmin(e), e);
    }
    assert.ok(!isPoolSurveyAdmin('someone@example.com'));
  });

  test('the pool group can sign in, and lands on the results', () => {
    assert.ok(canSignIn('pool.group@example.com'));
    assert.equal(adminHome('pool.group@example.com'), '/admin/pool-survey');
    assert.equal(adminHome('bookings@meadowbrookdartington.org'), '/admin/bookings');
  });

  test('the page checks the session, and only previews/dev skip it', () => {
    const src = readFileSync('src/pages/admin/pool-survey.astro', 'utf8');
    assert.match(src, /verifySession\(.*isPoolSurveyAdmin\)/);
    assert.match(src, /const openWithoutSignIn = isPreview \|\| import\.meta\.env\.DEV;/);
    assert.match(src, /if \(!actor && !openWithoutSignIn\) return Astro\.redirect\('\/admin\/signin', 302\);/);
    assert.match(src, /const sample = openWithoutSignIn &&/);
  });
});
