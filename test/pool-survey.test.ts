import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parsePostcode, validate, cleanText } from '../src/lib/pool-survey/validate.ts';
import { roster } from '../src/lib/pool-survey/questions.ts';
import {
  HEADERS, PEOPLE_HEADERS, responseRow, peopleRows, text, LAST_COLUMN, PEOPLE_LAST_COLUMN, columnLetter, TAB, PEOPLE_TAB,
} from '../src/lib/pool-survey/sheet-row.ts';
import { syncResponse, syncPending } from '../src/lib/pool-survey/sheets.ts';
import type { SurveySheetsApi } from '../src/lib/pool-survey/sheets.ts';
import type { SurveyStore, SurveyResponse } from '../src/lib/pool-survey/store.ts';
import { LEASE_MS, newSync } from '../src/lib/pool-survey/store.ts';
import { lookupArea, imdDecile } from '../src/lib/pool-survey/area.ts';
import { handle, fromForm } from '../src/pages/api/pool-survey.ts';
import { summarise } from '../src/lib/pool-survey/summary.ts';
import { lookupSector, locateSectors } from '../src/lib/pool-survey/geo.ts';
import type { GeoCache, Point } from '../src/lib/pool-survey/geo.ts';
import { sampleResponses } from '../src/lib/pool-survey/sample.ts';
import { isPoolSurveyAdmin, canSignIn, adminHome } from '../src/lib/booking/admin-auth.ts';

// The Meadowbrook community survey. What matters: the full postcode is never
// stored, skipped questions leave nothing behind, frequencies are per person, a
// response reaches both tabs of the sheet exactly once, and nothing a respondent
// types can run as a formula in the group's sheet.

const LONG_AGO = Date.now() - 60_000;

/** You, one other adult, one child 5–8. */
const full = (over: Record<string, unknown> = {}) => ({
  postcode: 'tq9 6ej', ageGroup: '35–44',
  household: { adults: '2', under5: '', age5to8: '1', age9to12: '', age13to17: '' },
  people: {
    'adults-1': { visit: 'Once a week', swim: 'Once a week', pool: 'Twice a week' },
    'adults-2': { visit: "Doesn't visit", swim: "Doesn't swim", pool: "Wouldn't use it" },
    'age5to8-1': { visit: 'Several times a week', swim: '2–3 times a month', pool: 'Once a week' },
  },
  visitsMeadowbrook: 'Yes', facilities: ['Playground', 'Bike Track'],
  swimPlaces: ['Totnes Pavilions', 'River'], travelDistance: '2–5 miles',
  wouldUse: 'Yes, definitely', purposes: ["Children's swimming lessons"], comments: 'Bring it back!',
  source: 'PTFA', startedAt: String(LONG_AGO),
  ...over,
});

const okAnswers = (over: Record<string, unknown> = {}) => {
  const r = validate(full(over));
  assert.ok(r.ok, JSON.stringify(r));
  return r.answers;
};

describe('postcode', () => {
  for (const [input, f, sector] of [
    ['TQ9 6EJ', 'TQ9 6EJ', 'TQ9 6'], ['tq96ej', 'TQ9 6EJ', 'TQ9 6'], ['  tq9  6ej ', 'TQ9 6EJ', 'TQ9 6'],
    ['TQ10 9AB', 'TQ10 9AB', 'TQ10 9'], ['EC1A 1BB', 'EC1A 1BB', 'EC1A 1'],
  ] as const) {
    test(`${input} -> ${f}`, () => {
      const p = parsePostcode(input);
      assert.equal(p?.full, f);
      assert.equal(p?.sector, sector);
    });
  }
  for (const bad of ['TQ9', 'TQ9 6', '', 'hello', 'TQ9 6E']) {
    test(`a full postcode is needed: rejects "${bad}"`, () => assert.equal(parsePostcode(bad), null));
  }
  test('the full postcode is beside the answers, never in them', () => {
    const r = validate(full());
    assert.ok(r.ok);
    assert.equal(r.fullPostcode, 'TQ9 6EJ');
    assert.ok(!JSON.stringify(r.answers).includes('6EJ'));
  });
});

describe('household roster', () => {
  test('you, other adults, then children by band', () => {
    assert.deepEqual(roster({ adults: 2, age5to8: 2, age13to17: 1 }).map((p) => p.label),
      ['You', 'Adult 2', 'Child 5–8 (1)', 'Child 5–8 (2)', 'Child 13–17']);
  });
  test('there is always at least you', () => assert.deepEqual(roster({}).map((p) => p.label), ['You']));
  test('capped, so the per-person rows stay short', () => {
    assert.equal(roster({ adults: 8, under5: 8, age5to8: 8 }).length, 12);
  });
});

describe('validation and skip logic', () => {
  test('a complete response, per person', () => {
    const a = okAnswers();
    assert.equal(a.postcodeSector, 'TQ9 6');
    assert.deepEqual(a.household, { adults: 2, under5: 0, age5to8: 1, age9to12: 0, age13to17: 0 });
    assert.deepEqual(a.people.map((p) => [p.label, p.visit, p.swim, p.pool]), [
      ['You', 'Once a week', 'Once a week', 'Twice a week'],
      ['Adult 2', "Doesn't visit", "Doesn't swim", "Wouldn't use it"],
      ['Child 5–8', 'Several times a week', '2–3 times a month', 'Once a week'],
    ]);
    assert.equal(a.likelyRegular, true);
    assert.equal(a.source, 'ptfa');
    assert.equal(a.lsoaCode, null); // filled in by the API
  });

  test('answers for people not in the household are ignored', () => {
    const a = okAnswers({ people: { ...full().people, 'adults-5': { visit: 'Daily', swim: 'Daily', pool: 'Daily' } } });
    assert.equal(a.people.length, 3);
  });

  test('every person needs a frequency', () => {
    const people = { ...full().people, 'age5to8-1': { visit: 'Daily', swim: 'Once a week' } };
    const r = validate(full({ people }));
    assert.ok(!r.ok && 'errors' in r && 'pool' in r.errors);
  });

  test('nobody visits Meadowbrook: visit answers and facilities dropped', () => {
    const a = okAnswers({ visitsMeadowbrook: 'No' });
    assert.ok(a.people.every((p) => p.visit === null));
    assert.deepEqual(a.facilities, []);
    assert.equal(a.visitsMeadowbrook, false);
  });

  test('"yes" but everyone "doesn\'t visit" counts as not visiting', () => {
    const people = Object.fromEntries(Object.entries(full().people).map(([k, v]) => [k, { ...v, visit: "Doesn't visit" }]));
    assert.equal(okAnswers({ people }).visitsMeadowbrook, false);
  });

  test('nobody swims: swim answers and distance dropped, and not required', () => {
    const people = Object.fromEntries(Object.entries(full().people).map(([k, v]) => [k, { visit: v.visit, pool: v.pool }]));
    const a = okAnswers({ swimPlaces: ['None of us swim at the moment'], people, travelDistance: undefined });
    assert.ok(a.people.every((p) => p.swim === null));
    assert.equal(a.travelDistance, null);
  });

  test('"none of us swim" plus a place keeps the place', () => {
    assert.deepEqual(okAnswers({ swimPlaces: ['None of us swim at the moment', 'Sea'] }).swimPlaces, ['Sea']);
  });

  test('"somewhere else" text is kept only when that box is ticked', () => {
    assert.equal(okAnswers({ swimPlacesOther: 'Plymouth Life Centre' }).swimPlacesOther, null);
    assert.equal(okAnswers({ swimPlaces: ['Another pool or somewhere else'], swimPlacesOther: 'Plymouth Life Centre' }).swimPlacesOther, 'Plymouth Life Centre');
  });

  test("nobody would use it: purposes dropped, not a likely regular", () => {
    const people = Object.fromEntries(Object.entries(full().people).map(([k, v]) => [k, { ...v, pool: "Wouldn't use it" }]));
    const a = okAnswers({ people, wouldUse: 'Definitely not' });
    assert.deepEqual(a.purposes, []);
    assert.equal(a.likelyRegular, false);
  });

  test('missing required answers are named', () => {
    const r = validate({ startedAt: String(LONG_AGO) });
    assert.ok(!r.ok && 'errors' in r);
    for (const k of ['postcode', 'ageGroup', 'visitsMeadowbrook', 'swimPlaces', 'wouldUse', 'pool']) {
      assert.ok(k in r.errors, `${k} should be required`);
    }
  });

  test('unknown options are ignored, not stored', () => {
    assert.deepEqual(okAnswers({ facilities: ['Playground', '<script>'] }).facilities, ['Playground']);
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

describe('area and deprivation', () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  test('the bundled IMD 2025 table covers England', () => {
    const table = JSON.parse(readFileSync('src/data/imd2025-deciles.json', 'utf8'));
    assert.ok(Object.keys(table).length > 33000);
    assert.ok(Object.values(table).every((d) => Number.isInteger(d) && (d as number) >= 1 && (d as number) <= 10));
    assert.equal(imdDecile('E01020155'), 3); // a South Hams LSOA, decile 3 in File 1
  });

  test('found: LSOA and decile', async () => {
    const f = (async () => json({ result: { lsoa21: 'South Hams 007D', codes: { lsoa21: 'E01020155' } } })) as typeof fetch;
    assert.deepEqual(await lookupArea('TQ9 5AA', f), { status: 'found', lsoaCode: 'E01020155', lsoaName: 'South Hams 007D', imdDecile: 3 });
  });

  test('older postcodes.io field names work too', async () => {
    const f = (async () => json({ result: { lsoa: 'South Hams 007D', codes: { lsoa: 'E01020155' } } })) as typeof fetch;
    assert.equal(((await lookupArea('TQ9 5AA', f)) as { imdDecile: number }).imdDecile, 3);
  });

  test('a postcode that does not exist', async () => {
    assert.deepEqual(await lookupArea('TQ9 9ZZ', (async () => json({ error: 'Postcode not found' }, 404)) as typeof fetch), { status: 'not-found' });
  });

  test('postcodes.io down is an error, not a rejection', async () => {
    const r = await lookupArea('TQ9 6EJ', (async () => { throw new Error('offline'); }) as typeof fetch);
    assert.equal(r.status, 'error');
  });
});

describe('the sheet rows', () => {
  test('headers are pinned (columns are referred to by letter in the sheet)', () => {
    assert.equal(HEADERS[0], 'Response ID');
    assert.equal(HEADERS.length, 31);
    assert.equal(LAST_COLUMN, 'AE');
    assert.equal(PEOPLE_HEADERS.length, 10);
    assert.equal(PEOPLE_LAST_COLUMN, 'J');
    assert.equal(columnLetter(26), 'Z');
    assert.equal(columnLetter(27), 'AA');
  });

  test('one cell per header', () => {
    const a = okAnswers();
    assert.equal(responseRow('PS-ABC123', new Date(), a).length, HEADERS.length);
    for (const row of peopleRows('PS-ABC123', new Date(), a)) assert.equal(row.length, PEOPLE_HEADERS.length);
  });

  test('per-person counts on the response row', () => {
    const row = responseRow('PS-ABC123', new Date(), okAnswers());
    const col = (h: string) => row[HEADERS.indexOf(h as (typeof HEADERS)[number])];
    assert.equal(col('People in household'), '3');
    assert.equal(col('People visiting weekly or more'), '2');
    assert.equal(col('People visiting at all'), '2');
    assert.equal(col("People who'd use it weekly or more"), '2');
    assert.equal(col("People who'd use it at all"), '2');
  });

  test('one People row per person, with the area repeated', () => {
    const a = { ...okAnswers(), lsoaCode: 'E01020155', imdDecile: 3 };
    const rows = peopleRows('PS-ABC123', new Date(), a);
    assert.deepEqual(rows.map((r) => [r[2], r[3], r[6], r[8], r[9]]), [
      ['You', 'Adult', 'Twice a week', 'E01020155', '3'],
      ['Adult 2', 'Adult', "Wouldn't use it", 'E01020155', '3'],
      ['Child 5–8', '5–8', 'Once a week', 'E01020155', '3'],
    ]);
  });

  test('free text cannot be a formula', () => {
    const row = responseRow('PS-ABC123', new Date(), okAnswers({ comments: '=IMPORTXML("http://x","//a")' }));
    assert.equal(row[HEADERS.indexOf('Anything else')], `'=IMPORTXML("http://x","//a")`);
    assert.equal(text(null), '');
  });

  test('submitted time is London time', () => {
    assert.equal(responseRow('PS-ABC123', new Date('2026-07-01T11:30:00Z'), okAnswers())[1], '2026-07-01 12:30');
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

function fakeSheet(opts: { fail?: boolean; failTab?: string } = {}) {
  const tabs: Record<string, string[][]> = { [TAB]: [], [PEOPLE_TAB]: [] };
  let appends = 0;
  const api: SurveySheetsApi = {
    async readIds(tab) { if (opts.fail || opts.failTab === tab) throw new Error('Sheets 403'); return tabs[tab].map((r) => r[0]); },
    async writeHeader(tab, headers) { tabs[tab].push([...headers]); },
    async append(tab, rows, last) {
      appends += 1;
      const start = tabs[tab].length + 1;
      tabs[tab].push(...rows);
      return { updatedRange: `'${tab}'!A${start}:${last}${tabs[tab].length}` };
    },
  };
  return { api, tabs, get appends() { return appends; } };
}

describe('sync to the sheet', () => {
  beforeEach(() => { process.env.POOL_SURVEY_SHEET_ID = 'test-sheet'; });
  afterEach(() => { delete process.env.POOL_SURVEY_SHEET_ID; });

  const make = async (store: SurveyStore, id: string) =>
    store.create({ id, submittedAt: new Date(), answers: okAnswers(), sheet: newSync() });

  test('writes headers on empty tabs, then the rows: one response, one row per person', async () => {
    const store = memoryStore();
    const sheet = fakeSheet();
    await make(store, 'PS-AAAAAA');
    assert.equal(await syncResponse(store, sheet.api, 'PS-AAAAAA'), 'synced');
    assert.deepEqual(sheet.tabs[TAB][0], [...HEADERS]);
    assert.deepEqual(sheet.tabs[PEOPLE_TAB][0], [...PEOPLE_HEADERS]);
    assert.equal(sheet.tabs[TAB].length, 2);
    assert.equal(sheet.tabs[PEOPLE_TAB].length, 4);
    assert.equal(store.rows.get('PS-AAAAAA')!.sheet.appended, true);
  });

  test('rows already in a tab are not appended again', async () => {
    const store = memoryStore();
    const sheet = fakeSheet();
    sheet.tabs[PEOPLE_TAB].push([...PEOPLE_HEADERS], ['PS-BBBBBB'], ['PS-BBBBBB'], ['PS-BBBBBB']); // got this far, then crashed
    await make(store, 'PS-BBBBBB');
    assert.equal(await syncResponse(store, sheet.api, 'PS-BBBBBB'), 'synced');
    assert.equal(sheet.appends, 1); // only Responses
    assert.equal(sheet.tabs[PEOPLE_TAB].length, 4);
  });

  test('a failure on either tab keeps the response pending, and the next sync finishes it', async () => {
    const store = memoryStore();
    await make(store, 'PS-CCCCCC');
    assert.equal(await syncResponse(store, fakeSheet({ failTab: TAB }).api, 'PS-CCCCCC'), 'failed');
    const r = store.rows.get('PS-CCCCCC')!;
    assert.equal(r.sheet.appended, false);
    assert.match(r.sheet.lastError ?? '', /403/);
    const sheet = fakeSheet();
    assert.deepEqual(await syncPending(store, sheet.api), { synced: 1, failed: 0, disabled: false });
  });

  test('a held lease means another sync is doing it', async () => {
    const store = memoryStore();
    await make(store, 'PS-DDDDDD');
    await store.acquireLease('PS-DDDDDD', new Date());
    assert.equal(await syncResponse(store, fakeSheet().api, 'PS-DDDDDD'), 'busy');
  });

  test('no sheet configured: nothing is attempted', async () => {
    delete process.env.POOL_SURVEY_SHEET_ID;
    const store = memoryStore();
    const sheet = fakeSheet();
    await make(store, 'PS-EEEEEE');
    assert.equal(await syncResponse(store, sheet.api, 'PS-EEEEEE'), 'disabled');
    assert.equal(sheet.appends, 0);
  });
});

describe('POST /api/pool-survey', () => {
  beforeEach(() => { process.env.POOL_SURVEY_SHEET_ID = 'test-sheet'; });
  afterEach(() => { delete process.env.POOL_SURVEY_SHEET_ID; });

  const found = (async () => new Response(JSON.stringify({ result: { lsoa21: 'South Hams 007D', codes: { lsoa21: 'E01020155' } } }))) as typeof fetch;
  const post = (body: unknown, store: SurveyStore, sheets: SurveySheetsApi, f: typeof fetch = found) => handle(
    new Request('https://meadowbrookdartington.org/api/pool-survey', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), undefined, store, sheets, f);

  test('saves with the area, drops the postcode, copies to the sheet', async () => {
    const store = memoryStore();
    const sheet = fakeSheet();
    const res = await post(full(), store, sheet.api);
    assert.equal(res.status, 200);
    const saved = [...store.rows.values()][0];
    assert.equal(saved.answers.lsoaCode, 'E01020155');
    assert.equal(saved.answers.imdDecile, 3);
    assert.ok(!JSON.stringify(saved).includes('6EJ'), 'the full postcode must not be stored');
    assert.equal(sheet.tabs[TAB].length, 2);
  });

  test('an unknown postcode is sent back to be checked, and nothing is stored', async () => {
    const store = memoryStore();
    const res = await post(full(), store, fakeSheet().api, (async () => new Response('{}', { status: 404 })) as typeof fetch);
    assert.equal(res.status, 422);
    assert.ok((await res.json()).errors.postcode);
    assert.equal(store.rows.size, 0);
  });

  test('postcodes.io down: saved without the area rather than lost', async () => {
    const store = memoryStore();
    const res = await post(full(), store, fakeSheet().api, (async () => { throw new Error('offline'); }) as typeof fetch);
    assert.equal(res.status, 200);
    const saved = [...store.rows.values()][0];
    assert.equal(saved.answers.lsoaCode, null);
    assert.equal(saved.answers.postcodeSector, 'TQ9 6');
  });

  test('still says ok when the sheet is down; the response waits in the store', async () => {
    const store = memoryStore();
    assert.equal((await post(full(), store, fakeSheet({ fail: true }).api)).status, 200);
    assert.equal([...store.rows.values()][0].sheet.appended, false);
  });

  test('a successful sync sweeps up earlier failures', async () => {
    const store = memoryStore();
    await post(full(), store, fakeSheet({ fail: true }).api);
    const sheet = fakeSheet();
    await post(full(), store, sheet.api);
    assert.equal(sheet.tabs[TAB].length, 3);
  });

  test('invalid answers come back as field errors, and nothing is stored', async () => {
    const store = memoryStore();
    const res = await post({ startedAt: String(LONG_AGO) }, store, fakeSheet().api);
    assert.equal(res.status, 422);
    assert.ok((await res.json()).errors.postcode);
    assert.equal(store.rows.size, 0);
  });

  test('bots are told it worked, and nothing is stored', async () => {
    const store = memoryStore();
    assert.equal((await post(full({ website: 'x' }), store, fakeSheet().api)).status, 200);
    assert.equal(store.rows.size, 0);
  });

  test('form posts (no JavaScript) are read into the same shape', () => {
    const form = new FormData();
    form.append('postcode', 'TQ9 6EJ');
    form.append('household[adults]', '2');
    form.append('people[adults-1][visit]', 'Daily');
    form.append('people[adults-1][pool]', 'Once a week');
    form.append('swimPlaces', 'Sea');
    form.append('swimPlaces', 'River');
    assert.deepEqual(fromForm(form), {
      postcode: 'TQ9 6EJ', household: { adults: '2' },
      people: { 'adults-1': { visit: 'Daily', pool: 'Once a week' } }, swimPlaces: ['Sea', 'River'],
    });
  });
});

// ---- Results page ----

const resp = (id: string, at: string, over: Record<string, unknown> = {}, area: Partial<SurveyResponse['answers']> = {}): SurveyResponse =>
  ({ id, submittedAt: new Date(at), answers: { ...okAnswers(over), ...area }, sheet: newSync() });

describe('results summary', () => {
  const noPool = Object.fromEntries(Object.entries(full().people).map(([k, v]) => [k, { ...v, pool: "Wouldn't use it" }]));
  const rs = [
    resp('PS-1', '2027-01-10T10:00:00Z', {}, { imdDecile: 2 }),
    resp('PS-2', '2027-01-20T10:00:00Z', { postcode: 'TQ9 5AB', visitsMeadowbrook: 'No', wouldUse: 'Possibly' }, { imdDecile: 7 }),
    resp('PS-3', '2027-02-10T10:00:00Z', { people: noPool, wouldUse: 'Definitely not' }),
  ];

  test('headline counts, households and people', () => {
    const s = summarise(rs);
    assert.equal(s.total, 3);
    assert.equal(s.people, 9);
    assert.equal(s.visitors, 2);
    assert.equal(s.wouldUse, 1);
    assert.equal(s.likelyRegular, 1);
    assert.equal(s.peopleWeeklyPool, 4); // 2 each in PS-1 and PS-2
    assert.equal(s.mostDeprived, 1);
    assert.equal(s.areaKnown, 2);
  });

  test('frequencies are counted per person', () => {
    const pool = summarise(rs).questions.find((q) => q.key === 'pool')!;
    assert.equal(pool.of, 9);
    assert.equal(pool.unit, 'people');
    assert.equal(pool.tallies.find((t) => t.label === "Wouldn't use it")!.count, 5);
  });

  test('by sector, busiest first', () => {
    assert.deepEqual(summarise(rs).sectors.map((x) => [x.sector, x.total, x.visitors, x.deprived]), [['TQ9 6', 2, 2, 1], ['TQ9 5', 1, 0, 0]]);
  });

  test('date filter, in London days, inclusive', () => {
    assert.equal(summarise(rs, { to: '2027-01-31' }).total, 2);
    assert.equal(summarise(rs, { from: '2027-01-20', to: '2027-01-20' }).total, 1);
  });

  test('by local area (LSOA), with responses that have no area counted apart', () => {
    const s = summarise([
      resp('PS-A', '2027-01-10T10:00:00Z', {}, { lsoaCode: 'E01020150', lsoaName: 'South Hams 005B', imdDecile: 6 }),
      resp('PS-B', '2027-01-11T10:00:00Z', {}, { lsoaCode: 'E01020150', lsoaName: null, imdDecile: 6 }),
      resp('PS-C', '2027-01-12T10:00:00Z', {}, { lsoaCode: 'E01020180', lsoaName: null, imdDecile: 2 }),
      resp('PS-D', '2027-01-13T10:00:00Z'),
    ]);
    assert.deepEqual(s.areas.map((x) => [x.code, x.name, x.total, x.deprived]), [
      ['E01020150', 'South Hams 005B', 2, 0], ['E01020180', null, 1, 1],
    ]);
    assert.equal(s.areaUnknown, 1);
  });

  test('first-version test answers are left out, and counted as such', () => {
    const old = { id: 'PS-OLD', submittedAt: new Date(), answers: { postcodeSector: 'TQ9 6' }, sheet: newSync() } as unknown as SurveyResponse;
    const s = summarise([...rs, old]);
    assert.equal(s.total, 3);
    assert.equal(s.olderVersion, 1);
  });

  test('sample data is valid and plentiful', () => {
    const s = summarise(sampleResponses());
    assert.ok(s.total > 150);
    assert.ok(s.sectors.length > 8);
    assert.ok(s.people > s.total);
  });
});

describe('local area shapes for the map', () => {
  const geo = JSON.parse(readFileSync('public/data/lsoa-south-devon.geojson', 'utf8'));
  const codes = new Set(geo.features.map((f: { properties: { c: string } }) => f.properties.c));

  test('covers the area around Meadowbrook, with each area\'s deprivation decile', () => {
    assert.ok(geo.features.length > 250);
    for (const code of ['E01020150', 'E01020180', 'E01020157']) assert.ok(codes.has(code), code);
    for (const f of geo.features) {
      assert.match(f.properties.c, /^E01\d{6}$/);
      assert.equal(f.properties.d, imdDecile(f.properties.c));
      assert.ok(['Polygon', 'MultiPolygon'].includes(f.geometry.type));
    }
  });

  test('every LSOA in the sample data is on the map', () => {
    for (const r of sampleResponses()) assert.ok(codes.has(r.answers.lsoaCode!), r.answers.lsoaCode!);
  });
});

describe('sector locations', () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  test("averages the sector's postcodes", async () => {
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
