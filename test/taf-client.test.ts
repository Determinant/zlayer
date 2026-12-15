import assert from 'node:assert/strict';
import test from 'node:test';
import { isTafReport, type TafReport } from '@zlayer/contracts';
import { TafClient, TAF_REFRESH_MS } from '../src/layers/metar-taf/taf/client';

const endpoint = new URL('https://app.test/api/weather/tafs.json');
const now = Date.parse('2026-09-17T19:00:00Z');
const report = (fields: Partial<TafReport> = {}): TafReport => ({ icaoId: 'KSFO', issueTime: '2026-09-17T18:00:00Z',
  validTimeFrom: now / 1000, validTimeTo: now / 1000 + 86400, rawTAF: 'TAF KSFO TEST', fcsts: [], ...fields });
const signal = () => new AbortController().signal;

test('TAF gateway hits preserve the source-check time for batched station results', async () => {
  const checkedAt = now - 50_000;
  const client = new TafClient(endpoint, { now: () => now, fetch: async () =>
    Response.json([report({ lat: 37, lon: -122 })], { headers: { 'X-Weather-Checked-At': String(checkedAt) } }) });
  await client.refresh('KSFO', signal());
  assert.equal(client.get('KSFO')?.checkedAt, checkedAt);
});

test('TAF refresh recovers after the wall clock moves backward', async () => {
  let time = now, calls = 0;
  const client = new TafClient(endpoint, { now: () => time, fetch: async () => {
    calls++;
    return Response.json([report({ lat: 37, lon: -122 })]);
  } });
  const refresh = () => client.refresh('KSFO', signal());
  await refresh();
  await refresh();
  assert.equal(calls, 1);
  time -= 60 * 60_000;
  await refresh();
  assert.equal(calls, 2);
  assert.equal(client.get('KSFO')?.checkedAt, time);
  assert.ok(client.get('KSFO')?.report);
});

test('requests only the selected station, selects the latest amendment, and throttles successful checks', async () => {
  let time = now;
  const calls: URL[] = [];
  const latest = report({ dbPopTime: '2026-09-17T18:05:00Z', rawTAF: 'TAF AMD KSFO TEST' });
  const client = new TafClient(endpoint, { now: () => time, fetch: async (input, init) => {
    calls.push(new URL(String(input)));
    assert.equal(init?.cache, 'no-store');
    return Response.json([report({ icaoId: 'KJFK' }), report(), latest]);
  } });
  await client.refresh(' ksfo ', signal());
  assert.equal(calls[0]?.pathname, '/api/weather/tafs.json');
  assert.deepEqual([...calls[0]!.searchParams], [['ids', 'KSFO'], ['format', 'json']]);
  assert.equal(client.get('KSFO')?.report?.rawTAF, latest.rawTAF);
  await client.refresh('KSFO', signal());
  assert.equal(calls.length, 1);
  time += TAF_REFRESH_MS;
  await client.refresh('KSFO', signal());
  assert.equal(calls.length, 2);
  await client.refresh('INVALID,ALL', signal());
  assert.equal(calls.length, 2);
});

test('offline and malformed responses preserve the cached forecast without reporting a successful refresh', async () => {
  let time = now;
  let response = Response.json([report()]);
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
  const client = new TafClient(endpoint, { now: () => time, storage, fetch: async () => response.clone() });
  await client.refresh('KSFO', signal());
  time += TAF_REFRESH_MS;
  for (const badResponse of [new Response(null, { status: 503 }), Response.json([{ rawTAF: 'invalid' }]), new Response('<html>app shell</html>')]) {
    response = badResponse;
    await client.refresh('KSFO', signal());
    assert.equal(client.get('KSFO')?.checkedAt, now);
    assert.ok(client.get('KSFO')?.error);
    assert.equal(client.get('KSFO')?.report?.rawTAF, report().rawTAF);
  }
  const restored = new TafClient(endpoint, { storage });
  assert.equal(restored.get('KSFO')?.checkedAt, undefined);
  assert.equal(restored.get('KSFO')?.report?.rawTAF, report().rawTAF);
});

test('204 and empty arrays mean no TAF; a missing or older report cannot erase a newer cached amendment', async () => {
  let time = now;
  let response = new Response(null, { status: 204 });
  const client = new TafClient(endpoint, { now: () => time, fetch: async () => response.clone() });
  const refresh = async () => { time += TAF_REFRESH_MS; await client.refresh('KSFO', signal()); };
  await refresh();
  assert.equal(client.get('KSFO')?.missing, true);
  assert.equal(client.get('KSFO')?.error, undefined);
  response = Response.json([report()]); await refresh();
  response = Response.json([]); await refresh();
  assert.equal(client.get('KSFO')?.missing, true);
  assert.equal(client.get('KSFO')?.report?.issueTime, report().issueTime);
  response = Response.json([report({ issueTime: '2026-09-17T12:00:00Z' })]); await refresh();
  assert.equal(client.get('KSFO')?.missing, true);
  assert.equal(client.get('KSFO')?.report?.issueTime, report().issueTime);
  response = Response.json([report({ issueTime: '2026-09-17T19:00:00Z', rawTAF: 'TAF KSFO CNL' })]); await refresh();
  assert.equal(client.get('KSFO')?.report?.rawTAF, 'TAF KSFO CNL');
});

test('cancelled requests cannot publish a report after the selected airport changes', async () => {
  const controller = new AbortController();
  const client = new TafClient(endpoint, { fetch: async () => { controller.abort(); return Response.json([report()]); } });
  await assert.rejects(client.refresh('KSFO', controller.signal), { name: 'AbortError' });
  assert.equal(client.get('KSFO'), undefined);
});

test('validates forecast units and nested structure, while tolerating unused upstream fields', () => {
  assert.ok(isTafReport({ ...report(), unused: 'allowed' }));
  for (const fields of [{ issueTime: 'invalid' }, { validTimeTo: NaN }, { rawTAF: '' },
    { fcsts: [{ timeFrom: now / 1000, timeTo: now / 1000 + 3600, clouds: [{ cover: 'BKN', base: '800' }] }] }]) {
    assert.equal(isTafReport({ ...report(), ...fields }), false);
  }
});

test('a failed direct request cannot discard a newer forecast received by an overlapping batch', async () => {
  let fail!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { fail = resolve; });
  const latest = report({ lat: 37.62, lon: -122.38, rawTAF: 'TAF AMD KSFO TEST' });
  const client = new TafClient(endpoint, { now: () => now, fetch: async input =>
    new URL(String(input)).searchParams.get('ids') === 'KSFO' ? pending : Response.json([latest]) });
  const direct = client.refresh('KSFO', signal());
  await client.refresh(['KSFO', 'KOAK'], signal());
  fail(new Response(null, { status: 503 }));
  await direct;
  assert.deepEqual(client.get('KSFO')?.report, latest);
  assert.equal(client.get('KSFO')?.checkedAt, now);
  assert.match(client.get('KSFO')!.error!, /503/);
});

test('TAF prefers usable issuance over future saved and response reports', async () => {
  let time = now;
  const current = report({ lat: 37, lon: -122, validTimeFrom: now / 1000 + 3600 });
  const future = { ...current, issueTime: '2026-10-17T18:00:00Z', rawTAF: 'TAF KSFO FUTURE' };
  const amended = { ...current, dbPopTime: '2026-09-17T18:05:00Z', rawTAF: 'TAF AMD KSFO CURRENT' };
  let records = [future, current, amended];
  const client = new TafClient(endpoint, { now: () => time,
    storage: { getItem: () => JSON.stringify([future]), setItem() {} },
    fetch: async () => Response.json(records),
  });
  const refresh = () => client.refresh('KSFO', signal());
  for (let i = 0; i < 2; i++) {
    await refresh();
    assert.equal(client.get('KSFO')?.report?.rawTAF, amended.rawTAF);
    assert.equal(client.get('KSFO')?.missing, false);
    records.reverse(); time += TAF_REFRESH_MS;
  }
  records = [future]; await refresh();
  assert.equal(client.get('KSFO')?.report?.rawTAF, amended.rawTAF, 'future issuance cannot replace usable cached weather');
  assert.equal(client.get('KSFO')?.missing, true);
});


test('unchanged TAF checks preserve content identity and skip persistence while amendments save', async () => {
  let time = now, writes = 0, current = report({ lat: 37, lon: -122 });
  const client = new TafClient(endpoint, { now: () => time,
    storage: { getItem: () => null, setItem: () => { writes++; } },
    fetch: async () => Response.json([current]) });
  await client.refresh('KSFO', signal());
  const first = client.get('KSFO')!.report;
  time += TAF_REFRESH_MS;
  await client.refresh('KSFO', signal());
  assert.equal(writes, 1);
  assert.equal(client.get('KSFO')!.report, first);
  assert.equal(client.get('KSFO')!.checkedAt, time);
  assert.equal(client.get('KSFO')!.missing, false);
  current = { ...current, rawTAF: 'TAF AMD KSFO CORRECTION' };
  time += TAF_REFRESH_MS;
  await client.refresh('KSFO', signal());
  assert.equal(writes, 2);
  assert.equal(client.get('KSFO')!.report!.rawTAF, current.rawTAF);
});


test('a nearby station list uses one bounded ID batch, caches missing reports, and restores complete forecasts offline', async () => {
  let saved: string | null = null, calls = 0;
  const storage = { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } };
  const ids = ['KNUQ', 'KSJC', 'KSFO', 'KOAK', 'KHAF'];
  const amendment = report({ icaoId: 'KSJC', rawTAF: 'TAF AMD KSJC TEST', dbPopTime: '2026-09-17T18:05:00Z' });
  const client = new TafClient(endpoint, { now: () => now, storage, fetch: async input => {
    calls++;
    const params = new URL(String(input)).searchParams;
    assert.equal(params.has('bbox'), false);
    assert.deepEqual(params.get('ids')!.split(','), [...ids].sort());
    return Response.json([report({ icaoId: 'KOAK' }), amendment, report({ icaoId: 'KSJC' }), report({ icaoId: 'KJFK' })]);
  } });
  await client.refresh(ids, signal());
  assert.equal(client.get('KNUQ')?.missing, true);
  assert.equal(client.get('KSJC')?.report?.rawTAF, amendment.rawTAF);
  assert.equal(client.get('KJFK'), undefined);
  await client.refresh([...ids].reverse(), signal());
  await client.refresh('KSJC', signal());
  assert.equal(calls, 1);
  const restored = new TafClient(endpoint, { storage });
  assert.equal(restored.get('KSJC')?.report?.rawTAF, amendment.rawTAF);
  assert.equal(restored.get('KSJC')?.checkedAt, undefined);
});
