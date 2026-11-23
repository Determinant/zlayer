import assert from 'node:assert/strict';
import test from 'node:test';

import type { MetarFeature } from '@zlayer/contracts';
import { mergeMetarsIntoAirports } from '@zlayer/domain';
import { MetarClient, METAR_REFRESH_MS } from '../src/layers/metar-taf/metar/client.js';
import { metarReportSummary } from '../src/layers/metar-taf/metar/summary.js';

const endpoint = new URL('https://example.test/weather');
const signal = () => new AbortController().signal;
const report = (id: string, obsTime = '2026-09-15T17:00:00Z'): MetarFeature => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [-122, 37] },
  properties: { id, obsTime, fltcat: 'VFR' },
});
const response = (...features: MetarFeature[]) => Response.json({ type: 'FeatureCollection', features });
const ids = (input: Parameters<typeof fetch>[0]) => new URL(String(input)).searchParams.get('ids')!.split(',');

test('gateway cache hits retain source age while local attempts throttle repeated demand', async () => {
  const now = Date.parse('2026-09-15T17:10:00Z'), checkedAt = now - 25_000;
  let calls = 0;
  const client = new MetarClient(endpoint, { now: () => now, fetch: async () => {
    calls++;
    return Response.json({ type: 'FeatureCollection', features: [report('KSFO')] },
      { headers: { 'X-Weather-Checked-At': String(checkedAt) } });
  } });
  await client.refresh(['KSFO'], signal());
  await client.refresh(['KSFO'], signal());
  assert.equal(calls, 1);
  assert.equal(client.get('KSFO')?.checkedAt, checkedAt);
  assert.equal(client.get('KSFO')?.attemptedAt, now);
  await client.refreshNearby([-122, 37], signal());
  assert.equal(client.nearbyStatus([-122, 37])?.checkedAt, checkedAt);
});

test('legacy NWS sensor caches cannot hide an older coded METAR; existing AWC caches survive', async () => {
  const sensor = report('KSFO', '2026-09-15T17:05:00Z');
  sensor.properties = { ...sensor.properties, source: 'NWS', rawOb: '', wspd: null };
  const awc = report('KOAK');
  awc.properties.rawOb = 'METAR KOAK 151700Z 28010KT 10SM CLR';
  let saved = JSON.stringify({ type: 'FeatureCollection', features: [sensor, awc] });
  const storage = { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } };
  const coded = report('KSFO');
  coded.properties = { ...coded.properties, rawOb: 'METAR KSFO 151700Z 02003KT 10SM SCT006', wspd: 3 };
  const client = new MetarClient(endpoint, { storage, now: () => Date.parse('2026-09-15T17:10:00Z'),
    fetch: async () => response(coded) });
  assert.equal(client.get('KSFO'), undefined);
  assert.deepEqual(client.get('KOAK')?.report, awc);
  await client.refresh(['KSFO'], signal());
  assert.deepEqual(client.get('KSFO')?.report, coded);
  assert.equal(client.get('KSFO')?.missing, false);
  const restored = new MetarClient(endpoint, { storage });
  assert.deepEqual(restored.get('KSFO')?.report, coded);
  assert.deepEqual(restored.get('KOAK')?.report, awc);
});

for (const nearby of [false, true]) test(`${nearby ? 'nearby' : 'station'} refresh replaces a future METAR and recovers after clock rollback`, async () => {
  const current = report('KSFO'), future = report('KSFO', '2026-09-16T17:00:00Z');
  let now = Date.parse('2026-09-15T18:00:00Z'), calls = 0;
  let records = [future, current];
  const storage = { getItem: () => JSON.stringify({ type: 'FeatureCollection', features: [future] }), setItem() {} };
  const client = new MetarClient(endpoint, { storage, now: () => now,
    fetch: async () => { calls++; return response(...records); } });
  const refresh = () => nearby ? client.refreshNearby([-122, 37], signal()) : client.refresh(['KSFO'], signal());
  await refresh();
  assert.equal(client.get('KSFO')?.report?.properties.obsTime, current.properties.obsTime);
  assert.equal(client.get('KSFO')?.missing, false, 'valid current data replaces the bad saved timestamp');
  await refresh();
  assert.equal(calls, 1, 'normal refresh throttling still applies');
  now -= 60 * 60_000;
  records = [current, future];
  await refresh();
  assert.equal(calls, 2, 'clock rollback does not suppress revalidation');
  assert.equal(client.get('KSFO')?.report?.properties.obsTime, current.properties.obsTime,
    'batch order cannot promote a future report');
});

test('fetches only requested stations, caches overlaps and empty results, and refreshes after one minute', async () => {
  let now = 1_000;
  const requested: string[][] = [];
  const client = new MetarClient(endpoint, {
    now: () => now,
    fetch: async (input) => {
      assert.equal(new URL(String(input)).searchParams.has('hours'), false, 'map colors need latest reports, not history');
      requested.push(ids(input));
      return response(...ids(input).filter((id) => id !== 'KEMPTY').map((id) => report(id)));
    },
  });
  await client.refresh(['KSFO', 'KHWD', 'KEMPTY'], signal());
  now += 10_000;
  await client.refresh(['KHWD', 'KEMPTY', 'KOAK'], signal());
  await client.refresh(['KSFO'], signal());
  assert.deepEqual(requested, [['KSFO', 'KHWD', 'KEMPTY'], ['KOAK']]);
  assert.equal(client.snapshot().metars.features.length, 3);
  now += METAR_REFRESH_MS;
  await client.refresh(['KOAK'], signal());
  assert.deepEqual(requested.at(-1), ['KOAK']);
  assert.equal(client.snapshot().metars.features.length, 3, 'off-screen reports remain cached');
});

test('retains the newest observation after older or empty responses and restores it after reload', async () => {
  let saved: string | null = null;
  const storage = { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } };
  let now = 100_000;
  let next = report('KSFO');
  let empty = false;
  const client = new MetarClient(endpoint, {
    now: () => now, storage,
    fetch: async () => empty ? new Response(null, { status: 204 }) : response(next),
  });
  await client.refresh(['KSFO'], signal());
  now += METAR_REFRESH_MS;
  next = report('KSFO', '2026-09-15T16:00:00Z');
  await client.refresh(['KSFO'], signal());
  assert.equal(client.snapshot().stations.get('KSFO')?.report?.properties.obsTime, '2026-09-15T17:00:00Z');
  now += METAR_REFRESH_MS;
  empty = true;
  await client.refresh(['KSFO'], signal());
  const entry = client.snapshot().stations.get('KSFO');
  assert.equal(entry?.missing, true);
  assert.equal(entry?.report?.properties.obsTime, '2026-09-15T17:00:00Z');
  const restored = new MetarClient(endpoint, { storage });
  assert.deepEqual(restored.snapshot().metars, client.snapshot().metars);
  assert.equal(restored.snapshot().stations.get('KSFO')?.checkedAt, undefined, 'reload revalidates');
});

test('cache selection and airport enrichment agree on station aliases and mixed observation time formats', async () => {
  const latest = Date.parse('2026-09-15T18:00:00Z');
  const reports: MetarFeature[] = [
    { ...report('KSFO'), properties: { id: ' ksfo ', obsTime: (latest - 60_000) / 1000, rawOb: 'OLDER' } },
    { ...report('KSFO'), properties: { id: ' ', icaoId: ' ksfo ', obsTime: latest, rawOb: 'LATEST' } },
    { ...report('KSFO'), properties: { id: 'KSFO', obsTime: '2026-09-15T17:00:00Z', rawOb: 'OLDEST' } },
  ];
  const client = new MetarClient(endpoint, { now: () => latest, fetch: async () => response(...reports) });
  await client.refresh([' ksfo '], signal());
  const snapshot = client.snapshot();
  assert.deepEqual([...snapshot.stations.keys()], ['KSFO']);
  const cached = snapshot.stations.get('KSFO');
  assert.equal(cached?.report?.properties.rawOb, 'LATEST');
  assert.equal(metarReportSummary(cached, latest + 60_000).age, '1m old');
  const airport = { type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [-122, 37] as [number, number] },
    properties: { icaoId: ' ksfo ', faaId: 'SFO' } };
  for (const features of [reports, snapshot.metars.features]) {
    const merged = mergeMetarsIntoAirports({ type: 'FeatureCollection', features: [airport],
      meta: { revision: 'test', layer: 'airports', returned: 1, truncated: false } }, { type: 'FeatureCollection', features });
    assert.equal(merged.features[0]!.properties.rawMetar, 'LATEST');
    assert.equal(merged.features[0]!.properties.metarObservedAt, '2026-09-15T18:00:00.000Z');
  }
});

test('retries transient errors once, preserves failed batches, and throttles failures for a minute', async () => {
  let fail = false;
  let now = 1_000;
  let attempts = 0;
  const client = new MetarClient(endpoint, {
    now: () => now, retryDelayMs: 0,
    fetch: async (input) => {
      attempts++;
      if (fail && ids(input).includes('K000')) return new Response(null, { status: 504 });
      return response(...ids(input).map((id) => report(id)));
    },
  });
  const stations = Array.from({ length: 101 }, (_, i) => `K${String(i).padStart(3, '0')}`);
  await client.refresh(stations, signal());
  assert.equal(attempts, 2);
  now += METAR_REFRESH_MS;
  fail = true;
  await client.refresh(stations, signal());
  assert.equal(attempts, 5);
  const snapshot = client.snapshot();
  assert.equal(snapshot.metars.features.length, 101);
  assert.match(snapshot.stations.get('K000')?.error ?? '', /504/);
  assert.equal(snapshot.stations.get('K100')?.error, undefined);
  assert.equal(snapshot.stations.get('K000')?.checkedAt, 1_000);
  await client.refresh(['K000'], signal());
  assert.equal(attempts, 5, 'panning must not hammer a failed station');
});

test('does not retry rate-limit/client errors or malformed documents', async () => {
  for (const status of [400, 429, 200]) {
    let attempts = 0;
    const client = new MetarClient(endpoint, {
      retryDelayMs: 0,
      fetch: async () => { attempts++; return new Response('{}', { status }); },
    });
    await client.refresh(['KSFO'], signal());
    assert.equal(attempts, 1);
    assert.ok(client.snapshot().stations.get('KSFO')?.error);
  }
});

test('bounds concurrency and cancels obsolete requests without starting queued batches', async () => {
  let calls = 0;
  const controller = new AbortController();
  const client = new MetarClient(endpoint, {
    fetch: async (_input, options) => {
      calls++;
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
      });
    },
  });
  const pending = client.refresh(Array.from({ length: 301 }, (_, i) => `K${i}`), controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls, 2);
  assert.equal(client.snapshot().stations.size, 0, 'cancellation is not a station failure');
});

test('times out a hanging request, retries once, and releases the refresh', async () => {
  let calls = 0;
  // AbortSignal.timeout uses an unreferenced timer in Node.
  const keepAlive = setInterval(() => {}, 1_000);
  try {
    const client = new MetarClient(endpoint, {
      timeoutMs: 5, retryDelayMs: 0,
      fetch: async (_input, options) => {
        calls++;
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
        });
      },
    });
    await client.refresh(['KSFO'], signal());
    assert.equal(calls, 2);
    assert.ok(client.snapshot().stations.get('KSFO')?.error);
  } finally { clearInterval(keepAlive); }
});

test('recovers from network failure and caches only requested IDs from a full static snapshot', async () => {
  let calls = 0;
  const client = new MetarClient(endpoint, {
    retryDelayMs: 0,
    fetch: async () => {
      if (++calls === 1) throw new TypeError('Failed to fetch');
      return response(report('KSFO'), report('KJFK'));
    },
  });
  await client.refresh(['KSFO'], signal());
  assert.equal(calls, 2);
  assert.deepEqual([...client.snapshot().stations.keys()], ['KSFO']);
});

test('storage failures and invalid persisted data do not prevent live observations', async () => {
  for (const getItem of [() => '{broken', () => { throw new Error('denied'); }]) {
    const client = new MetarClient(endpoint, {
      storage: { getItem, setItem: () => { throw new Error('quota'); } },
      fetch: async () => response(report('KSFO')),
    });
    await client.refresh(['KSFO'], signal());
    assert.equal(client.snapshot().metars.features.length, 1);
  }
});

test('airport summary distinguishes observation age, successful checks, and stale/failed reports', () => {
  const now = Date.parse('2026-09-15T17:15:00Z');
  const entry = { report: report('KSFO'), checkedAt: now };
  assert.deepEqual(metarReportSummary(entry, now), {
    cached: false, label: 'Updated', age: '15m old', details: ['Checked now'],
  });
  assert.deepEqual(metarReportSummary(entry, now + 59_999).details, ['Checked now']);
  assert.deepEqual(metarReportSummary(entry, now + 60_000).details, ['Checked 1m ago']);
  assert.equal(metarReportSummary(entry, now + 45 * 60_000).age, '1h old');
  assert.deepEqual(metarReportSummary({ checkedAt: now, missing: true }, now), {
    cached: false, label: 'No report', age: undefined,
    details: ['No recent report returned', 'Checked now'],
  });
  assert.equal(metarReportSummary(entry, now + 120_000).cached, true);
  assert.equal(metarReportSummary({ report: report('KSFO') }, now).cached, true);
  assert.ok(metarReportSummary({ ...entry, error: '504' }, now).details.includes('Refresh unavailable'));
  assert.equal(metarReportSummary({ ...entry, missing: true }, now).label, 'Cached report');
});

test('unchanged reports preserve render identity and skip persistence; corrections still publish', async () => {
  let now = Date.parse('2026-09-15T17:10:00Z'), writes = 0;
  let correction = false;
  const client = new MetarClient(endpoint, { now: () => now,
    storage: { getItem: () => null, setItem() { writes++; } },
    fetch: async input => response(...ids(input).map(id => ({ ...report(id), properties: {
      ...report(id).properties, fltcat: correction ? 'IFR' : 'VFR',
    } }))),
  });
  const stations = Array.from({ length: 250 }, (_, i) => `K${i}`);
  await client.refresh(stations, signal());
  assert.equal(writes, 1, 'all batches share one durable write');
  const first = client.snapshot();
  now += METAR_REFRESH_MS;
  await client.refresh([...stations].reverse(), signal());
  assert.equal(writes, 1);
  assert.equal(client.snapshot().metars, first.metars, 'check order does not change render content identity');
  assert.equal(client.get('K0')?.checkedAt, now);
  assert.equal(client.get('K0')?.missing, false);
  now += METAR_REFRESH_MS; correction = true;
  await client.refresh(['K0'], signal());
  assert.equal(writes, 2);
  assert.notEqual(client.snapshot().metars, first.metars);
  assert.equal(client.get('K0')?.report?.properties.fltcat, 'IFR', 'same-time corrections are not discarded');
});

test('overlapping station consumers share work and cancel only after the last release', async () => {
  const held: { ids: string[]; signal: AbortSignal; resolve: (response: Response) => void }[] = [];
  const client = new MetarClient(endpoint, { fetch: (input, options) => new Promise((resolve, reject) => {
    const signal = options!.signal!;
    held.push({ ids: ids(input), signal, resolve });
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }) });
  const map = new AbortController(), card = new AbortController();
  const mapRead = client.refresh(['KSFO', 'KOAK'], map.signal);
  const cardRead = client.refresh(['KSFO', 'KSJC'], card.signal);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(held.map(item => item.ids), [['KSFO', 'KOAK'], ['KSJC']]);
  map.abort(); await assert.rejects(mapRead, { name: 'AbortError' });
  assert.equal(held[0]!.signal.aborted, false, 'the card retains the shared map batch');
  for (const item of held) item.resolve(response(...item.ids.map(id => report(id))));
  await cardRead;
  assert.ok(client.get('KSFO')?.report);
  const controller = new AbortController();
  const last = client.refresh(['KNEW'], controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  assert.equal(held.at(-1)!.signal.aborted, true, 'last cancellation aborts immediately');
  await assert.rejects(last, { name: 'AbortError' });
  assert.equal(client.get('KNEW'), undefined);
});

test('empty and failed checks notify freshness without rewriting saved observations', async () => {
  let now = Date.parse('2026-09-15T17:10:00Z'), writes = 0, updates = 0;
  let status = 204;
  const saved = JSON.stringify({ type: 'FeatureCollection', features: [report('KSFO')] });
  const client = new MetarClient(endpoint, { now: () => now,
    storage: { getItem: () => saved, setItem() { writes++; } }, fetch: async () => new Response(null, { status }) });
  client.subscribe(() => updates++);
  await client.refresh(['KSFO'], signal());
  now += METAR_REFRESH_MS; status = 400;
  await client.refresh(['KSFO'], signal());
  assert.equal(writes, 0); assert.equal(updates, 2);
  assert.ok(client.get('KSFO')?.error);
});
