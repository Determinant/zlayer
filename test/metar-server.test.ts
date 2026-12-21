import assert from 'node:assert/strict';
import test from 'node:test';
import { createMetarRequests } from '../tools/info-server/metar-requests';
import { digest, type Payload } from '../tools/info-server/upstream';
import { HttpError, resourceFor, type Resource } from '../tools/info-server/weather-resources';

const signal = new AbortController().signal;
const query = (ids: string, extra = '') => resourceFor(`/api/weather/metars.geojson?ids=${ids}${extra}`);
const payload = (resource: Resource, checkedAt: number): Payload => {
  const body = Buffer.from(JSON.stringify({ type: 'FeatureCollection', features: new URL(resource.url).searchParams.get('ids')!.split(',').map(id => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [-122, 37] }, properties: { id, rawOb: `METAR ${id}` },
  })) }));
  return { body, status: 200, headers: { 'content-type': 'application/json' }, checkedAt, sha256: digest(body) };
};

test('station reuse expires, rejects future checks after rollback, and recovers from failed acquisition', async () => {
  let now = 100_000, failed = false;
  const calls: string[] = [];
  const read = createMetarRequests(async resource => {
    calls.push(new URL(resource.url).searchParams.get('ids')!);
    if (failed) throw new HttpError(502, 'Unavailable');
    return payload(resource, now);
  }, { now: () => now });
  await read(query('KSFO,KOAK'), signal);
  now += 29_000;
  assert.equal((await read(query('KSFO'), signal)).checkedAt, 100_000);
  assert.equal(calls.length, 1);
  now += 1000; failed = true;
  await assert.rejects(read(query('KSFO'), signal), /Unavailable/);
  failed = false;
  assert.equal((await read(query('KSFO'), signal)).checkedAt, now);
  now -= 60_000;
  assert.equal((await read(query('KSFO'), signal)).checkedAt, now);
  assert.deepEqual(calls, ['KOAK,KSFO', 'KSFO', 'KSFO', 'KSFO']);
});

for (const budget of [{ maxEntries: 1 }, { maxBytes: 600 }]) test(`station retention stays bounded by ${Object.keys(budget)[0]}`, async () => {
  const calls: string[] = [];
  const read = createMetarRequests(async resource => {
    calls.push(new URL(resource.url).searchParams.get('ids')!);
    return payload(resource, 100_000);
  }, { now: () => 100_000, ...budget });
  const first = await read(query('KOAK,KSFO'), signal);
  assert.equal(JSON.parse(first.body.toString()).features.length, 2, 'eviction cannot truncate an in-flight response');
  await read(query('KSFO'), signal);
  assert.equal(calls.length, 1, 'recent station survives');
  await read(query('KOAK'), signal);
  assert.deepEqual(calls, ['KOAK,KSFO', 'KOAK']);
});

test('history and area queries bypass latest-station reuse', async () => {
  const calls: string[] = [];
  const read = createMetarRequests(async resource => {
    calls.push(resource.url);
    return payload(query('KSFO'), 100_000);
  }, { now: () => 100_000 });
  await read(query('KSFO'), signal);
  const history = query('KSFO', '&hours=2'), nearby = resourceFor('/api/weather/metars.geojson?bbox=36,-123,38,-121');
  await read(history, signal); await read(nearby, signal);
  await read(query('KSFO'), signal);
  assert.equal(calls.length, 3);
  assert.equal(calls[1], history.url); assert.equal(calls[2], nearby.url);
});

test('an outgoing batch includes expiring station checks without forcing a read for cache-only hits', async () => {
  let now = 100_000;
  const calls: string[] = [];
  const read = createMetarRequests(async resource => {
    calls.push(new URL(resource.url).searchParams.get('ids')!);
    return payload(resource, now);
  }, { now: () => now });
  await read(query('KSFO'), signal);
  now += 29_000;
  assert.equal((await read(query('KSFO'), signal)).checkedAt, 100_000);
  assert.equal((await read(query('KOAK,KSFO'), signal)).checkedAt, now);
  assert.deepEqual(calls, ['KSFO', 'KOAK,KSFO']);
});

test('overlapping batches share one recheck of just the station that expired while waiting', async () => {
  let now = 100_000;
  const calls: string[] = [];
  const read = createMetarRequests(async resource => {
    const ids = new URL(resource.url).searchParams.get('ids')!;
    calls.push(ids);
    const result = payload(resource, now);
    if (ids === 'KOAK') {
      await Promise.resolve();
      now += 7_000;
    }
    return result;
  }, { now: () => now });
  await read(query('KSFO'), signal);
  now += 24_000;
  const results = await Promise.all([read(query('KOAK,KSFO'), signal), read(query('KHWD,KOAK,KSFO'), signal)]);
  assert.deepEqual(calls, ['KSFO', 'KOAK', 'KHWD', 'KSFO']);
  for (const [index, result] of results.entries()) {
    assert.equal(result.checkedAt, 124_000, 'oldest contributing check wins, even after repair');
    assert.equal(JSON.parse(result.body.toString()).features.length, index + 2);
  }
});

test('an expired station that cannot be rechecked still fails the whole batch', async () => {
  let now = 100_000;
  const calls: string[] = [];
  const read = createMetarRequests(async resource => {
    const ids = new URL(resource.url).searchParams.get('ids')!;
    calls.push(ids);
    if (ids === 'KOAK') now += 7_000;
    else if (calls.length > 1) throw new HttpError(502, 'Station unavailable');
    return payload(resource, now);
  }, { now: () => now });
  await read(query('KSFO'), signal);
  now += 24_000;
  await assert.rejects(read(query('KOAK,KSFO'), signal), /Station unavailable/);
  assert.deepEqual(calls, ['KSFO', 'KOAK', 'KSFO']);
});

test('a second expiry during repair cannot loop or publish a partial response', async () => {
  let now = 100_000, calls = 0;
  const read = createMetarRequests(async resource => {
    const reply = payload(resource, now);
    if (++calls === 2) now += 7_000;
    else if (calls === 3) now += 24_000;
    return reply;
  }, { now: () => now });
  await read(query('KSFO'), signal);
  now += 24_000;
  await assert.rejects(read(query('KOAK,KSFO'), signal), /expired/);
  assert.equal(calls, 3);
});

test('repair cannot outlive the remaining window or cache a late response', async t => {
  let now = 100_000, calls = 0;
  const timeout = new AbortController();
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    assert.equal(ms, 1_000);
    return timeout.signal;
  });
  const read = createMetarRequests(async resource => {
    if (++calls === 2) now += 29_000;
    if (calls === 3) timeout.abort(new DOMException('Time limit', 'TimeoutError'));
    return payload(resource, now);
  }, { now: () => now });
  await read(query('KSFO'), signal);
  now += 5_000;
  await assert.rejects(read(query('KOAK,KSFO'), signal), { name: 'TimeoutError' });
  await read(query('KSFO'), signal);
  assert.equal(calls, 4, 'a late check must be acquired again');
});

test('a slow missing station cannot freshen an expired contributing check', async () => {
  let now = 100_000;
  const read = createMetarRequests(async resource => {
    if (new URL(resource.url).searchParams.get('ids') === 'KOAK') now += 30_000;
    return payload(resource, now);
  }, { now: () => now });
  await read(query('KSFO'), signal);
  await assert.rejects(read(query('KOAK,KSFO'), signal), /expired/);
  assert.equal((await read(query('KOAK,KSFO'), signal)).checkedAt, now);
});

test('unexpected stations reject the complete batch without publishing empty station checks', async () => {
  let valid = false, calls = 0;
  const read = createMetarRequests(async resource => {
    calls++;
    return payload(valid ? resource : query('KOAK'), 100_000);
  }, { now: () => 100_000 });
  await assert.rejects(read(query('KSFO'), signal), /unrequested/);
  valid = true;
  const result = await read(query('KSFO'), signal);
  assert.equal(JSON.parse(result.body.toString()).features[0].properties.id, 'KSFO');
  assert.equal(calls, 2);
});
