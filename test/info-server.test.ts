import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import fs, { mkdtemp, open, readdir, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { WeatherCache } from '../tools/info-server/cache';
import { createInfoServer } from '../tools/info-server/server';
import { HttpError, InvalidForecastSourceError, advisoryResource, modelResource, resourceFor, type Resource } from '../tools/info-server/weather-resources';
import { createUpstream, digest, type Payload } from '../tools/info-server/upstream';
import { sourceBlocks, sourceRecordKey } from '../tools/info-server/source-records';
import { advisorySource, WEATHER_NOW } from './fixtures/awc-advisories';
import { gairmetResponse } from './fixtures/gairmet-cache';
import cwaNullHazard from './fixtures/awc-cwa-null-hazard.json';
import cwaOpenRing from './fixtures/cwa-open-ring-2026-10-09.json';
import { isAwcAdvisorySnapshot } from '@zlayer/contracts';

const icing = 'dafs/prod/dafs.20260923/dafs.t00z.ifi.3km.conus.f001.grib2';
const metar = '/api/weather/metars.geojson?ids=KSFO&format=geojson';
const collection = { type: 'FeatureCollection' as const, features: [] };
const indexBody = '1:0:d=2026092300:ICESEV:1000 m above mean sea level:1 hour fcst:\n';
const signal = new AbortController().signal;
const payload = (body = 'weather'): Payload => ({ body: Buffer.from(body), status: 200,
  headers: { 'content-type': 'application/json' }, checkedAt: Date.now(), sha256: digest(Buffer.from(body)) });
async function directory(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), 'zlayer-weather-'));
  t.after(() => rm(path, { recursive: true, force: true })); return path;
}
async function http(t: TestContext, fetcher: typeof fetch, now = Date.now) {
  const app = await createInfoServer({ directory: await directory(t), fetch: fetcher, spacing: 0, startUpdates: false, now });
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const address = app.server.address();
  assert.ok(address && typeof address === 'object');
  return { ...app, origin: `http://127.0.0.1:${address.port}` };
}
function grib() {
  const body = Buffer.alloc(32); body.write('GRIB'); body[7] = 2;
  body.writeBigUInt64BE(32n, 8); body.write('7777', 28); return body;
}

function gate<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test('clock rollback keeps a cached source failure bounded by its original retry delay', async t => {
  let now = WEATHER_NOW, calls = 0;
  const cache = new WeatherCache({ directory: await directory(t), maxBytes: 1024, now: () => now, load: async () => {
    if (!calls++) throw new HttpError(502, 'Temporary source failure', 5);
    return { ...payload(), checkedAt: now };
  } });
  await cache.restore();
  const resource = resourceFor(metar);
  await assert.rejects(cache.get(resource), { status: 502 });
  now -= 3600_000;
  await assert.rejects(cache.get(resource), { status: 502 });
  assert.equal(calls, 1, 'rollback does not bypass the remaining backoff');
  now += 5000;
  assert.equal((await cache.get(resource)).checkedAt, now);
  assert.equal(calls, 2);
});

test('gateway canonicalizes bounded queries and rejects arbitrary paths, queries and ranges', () => {
  assert.equal(resourceFor('/api/weather/metars.geojson?ids=ksfo,KOAK,KSFO').key,
    resourceFor('/api/weather/metars.geojson?format=geojson&ids=KOAK,KSFO').key);
  for (const path of ['//example.com/', '/weather/awc/../metars.geojson?ids=KSFO',
    '/api/weather/metars.geojson?ids=KSFO&ids=KOAK', '/api/weather/metars.geojson?ids=KSFO&url=https://evil.test',
    '/api/weather/metars.geojson?bbox=90,-120,91,-119', '/api/weather/metars.geojson#fragment',
    '/weather/awc/gairmet.json?date=2026-01-01', '/weather/noaa/gfs/prod/file', '/weather/%2e%2e/private']) {
    assert.throws(() => resourceFor(path), HttpError, path);
  }
  assert.throws(() => modelResource(icing.replace('20260923', '20260230') + '.idx'), { status: 400 });
  assert.throws(() => modelResource(icing + '.idx', undefined, 'a'.repeat(64)), { status: 400 });
  for (const range of ['', 'bytes=0-1,4-8', 'bytes=-20', 'bytes=20-1', 'bytes=0-8388608']) {
    assert.throws(() => modelResource(icing, range), { status: 416 });
  }
});

test('concurrent HTTP requests share one upstream read; hits retain the source-check timestamp', async t => {
  let calls = 0;
  const app = await http(t, async () => { calls++; return Response.json(collection); });
  const responses = await Promise.all(Array.from({ length: 12 }, () => fetch(app.origin + metar)));
  for (const response of responses) assert.deepEqual(await response.json(), collection);
  assert.equal(calls, 1);
  const hit = await fetch(app.origin + metar);
  assert.equal(hit.headers.get('x-weather-cache'), 'HIT');
  assert.equal(hit.headers.get('x-weather-checked-at'), responses[0]!.headers.get('x-weather-checked-at'));
  assert.equal(hit.headers.get('cache-control'), 'no-store');
  await hit.arrayBuffer();
  const weather = app.metrics.status.weather;
  assert.equal(weather.query!.count, 13);
  assert.equal(weather.query!.hits + weather.query!.misses, 13);
  assert.ok(weather.query!.hits && weather.query!.misses);
  assert.equal(weather.artifact!.count, 0);
  for (const path of ['/weather/noaa/' + icing, '/api/weather/noaa/' + icing, '/weather/awc/gairmet.json']) {
    assert.equal((await fetch(app.origin + path)).status, 404);
  }
  assert.equal((await fetch(app.origin + metar, { method: 'POST' })).status, 405);
});

test('report queries share a transient upstream retry before the gateway caches a failure', async t => {
  let now = WEATHER_NOW;
  const calls = new Map<string, number>();
  const app = await http(t, async input => {
    const url = new URL(String(input)), id = url.searchParams.get('ids')!;
    calls.set(id, (calls.get(id) ?? 0) + 1);
    if (calls.get(id) === 1) {
      now += 1_000;
      if (id === 'KMMH') throw new TypeError('Connection failed');
      return new Response(null, { status: id === 'KSFO' ? 504 : 502 });
    }
    return Response.json(url.pathname.endsWith('/taf') ? [] : collection);
  }, () => now);
  for (const path of [metar, metar.replace('KSFO', 'KMMH'), '/api/weather/tafs.json?ids=KOAK']) {
    const replies = await Promise.all([fetch(app.origin + path), fetch(app.origin + path)]);
    for (const reply of replies) {
      assert.equal(reply.status, 200);
      assert.equal(reply.headers.get('x-weather-checked-at'), String(now));
      await reply.arrayBuffer();
    }
  }
  assert.deepEqual(Object.fromEntries(calls), { KSFO: 2, KMMH: 2, KOAK: 2 });
});

test('report retries stay bounded and respect upstream delays, invalid data and cancellation', async () => {
  for (const [status, retryAfter, attempts] of [[502, undefined, 2], [504, '30', 1],
    [200, undefined, 1], [403, undefined, 1], [503, '30', 1]] as const) {
    let calls = 0;
    const upstream = createUpstream({ signal, spacing: 0, fetch: async () => {
      calls++;
      return new Response('{}', { status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} });
    } });
    await assert.rejects(upstream(resourceFor(metar)), (error: unknown) =>
      error instanceof HttpError && (!retryAfter || error.retryAfter >= Number(retryAfter)));
    assert.equal(calls, attempts, String(status));
  }
  const controller = new AbortController();
  let calls = 0;
  const upstream = createUpstream({ signal, spacing: 0, fetch: async () => {
    calls++; controller.abort(); throw new TypeError('Disconnected');
  } });
  await assert.rejects(upstream(resourceFor(metar), controller.signal), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('overlapping latest METAR queries share station checks and retain the oldest contributing source time', { timeout: 10_000 }, async t => {
  let now = WEATHER_NOW;
  const calls: string[][] = [];
  const started = gate(), finish = gate();
  t.after(() => finish.resolve());
  const app = await http(t, async input => {
    const ids = new URL(String(input)).searchParams.get('ids')!.split(',');
    calls.push(ids);
    if (ids.includes('KSFO')) { started.resolve(); await finish.promise; }
    return Response.json({ type: 'FeatureCollection', features: ids.filter(id => id !== 'KSQL').map(id => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [-122, 37] }, properties: { id, rawOb: `METAR ${id}`, extraSourceField: 'preserved' },
    })) });
  }, () => now);
  const first = fetch(app.origin + '/api/weather/metars.geojson?ids=KSFO,KSQL');
  await started.promise;
  now += 1000;
  const second = fetch(app.origin + '/api/weather/metars.geojson?ids=KSFO,KOAK');
  while (calls.length < 2) { t.signal.throwIfAborted(); await new Promise(resolve => setImmediate(resolve)); }
  finish.resolve();
  const a = await first, b = await second;
  assert.deepEqual(calls, [['KSFO', 'KSQL'], ['KOAK']]);
  assert.equal((await a.json()).features.length, 1);
  assert.deepEqual((await b.json()).features.map((f: { properties: { id: string } }) => f.properties.id), ['KOAK', 'KSFO']);
  assert.equal(b.headers.get('x-weather-checked-at'), String(WEATHER_NOW));
  const third = await fetch(app.origin + '/api/weather/metars.geojson?ids=KSQL,KOAK');
  const body = await third.json();
  assert.equal(body.features.length, 1);
  assert.equal(body.features[0].properties.extraSourceField, 'preserved');
  assert.equal(third.headers.get('x-weather-checked-at'), String(WEATHER_NOW));
  assert.equal(calls.length, 2, 'positive and empty checks are shared across different lists');
});

test('shared cache fills finish once even after every viewer stops waiting', async t => {
  const started = gate<AbortSignal>(), finish = gate<Payload>();
  let calls = 0;
  const options = { directory: await directory(t), maxBytes: 4096,
    load: async (_resource: unknown, signal: AbortSignal) => { calls++; started.resolve(signal); return finish.promise; } };
  const cache = new WeatherCache(options);
  await cache.restore();
  const a = new AbortController(), b = new AbortController(), resource = resourceFor(metar);
  const first = cache.get(resource, undefined, a.signal), second = cache.get(resource, undefined, b.signal);
  const rejected = assert.rejects(first, { name: 'AbortError' }), otherRejected = assert.rejects(second, { name: 'AbortError' });
  const signal = await started.promise;
  a.abort(); await rejected;
  assert.equal(signal.aborted, false, 'the remaining viewer still needs this response');
  b.abort(); await otherRejected;
  assert.equal(signal.aborted, false, 'the server owns the fill after all viewers leave');
  finish.resolve(payload()); await cache.get(resource);
  assert.equal(calls, 1);
  assert.equal((await cache.get(resource)).hit, true);
});

test('server shutdown cancels shared work; a disconnected HTTP viewer does not', { timeout: 10_000 }, async t => {
  const started = gate<AbortSignal>(), canceled = gate<void>();
  const app = await http(t, async (_input, init) => {
    started.resolve(init!.signal!);
    await new Promise<void>((_resolve, reject) => init!.signal!.addEventListener('abort', () => {
      canceled.resolve(); reject(init!.signal!.reason);
    }, { once: true }));
    return Response.json(collection);
  });
  const controller = new AbortController();
  const request = assert.rejects(fetch(app.origin + metar, { signal: controller.signal }), { name: 'AbortError' });
  const upstreamSignal = await started.promise; controller.abort(); await request;
  assert.equal(upstreamSignal.aborted, false);
  await app.close(); await canceled.promise;
});

test('large catalogs use negotiated gzip without changing decoded content or source identity', async t => {
  const value = { ...collection, features: Array.from({ length: 100 }, () => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [-122, 37] },
    properties: { id: 'KSFO', text: 'forecast'.repeat(30) } })) };
  const app = await http(t, async () => Response.json(value));
  const compressed = await fetch(app.origin + metar, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(compressed.headers.get('content-encoding'), 'gzip');
  assert.equal(compressed.headers.get('vary'), 'Accept-Encoding');
  assert.ok(Number(compressed.headers.get('content-length')) < JSON.stringify(value).length / 10);
  assert.deepEqual(await compressed.json(), value);
  for (const encoding of ['identity', 'gzip;q=0', 'gzip;q=0.000, br']) {
    const plain = await fetch(app.origin + metar, { headers: { 'Accept-Encoding': encoding } });
    assert.equal(plain.headers.get('content-encoding'), null);
    assert.equal(plain.headers.get('x-weather-sha256'), compressed.headers.get('x-weather-sha256'));
    assert.deepEqual(await plain.json(), value);
  }
});

test('disk cache survives restart, detects corrupt bodies, and bounds storage', async t => {
  const path = await directory(t); let calls = 0;
  const options = { directory: path, maxBytes: 14, load: async () => { calls++; return payload(); } };
  const cache = new WeatherCache(options); await cache.restore();
  const first = await cache.get(resourceFor(metar));
  const restarted = new WeatherCache(options); await restarted.restore();
  assert.equal((await restarted.get(resourceFor(metar))).checkedAt, first.checkedAt);
  assert.equal(calls, 1);
  const [name] = await readdir(path); assert.ok(name);
  await writeFile(join(path, name), 'broken');
  await restarted.get(resourceFor(metar)); assert.equal(calls, 2);
  await Promise.all(['KOAK', 'KSQL', 'KHWD'].map(id => restarted.get(resourceFor(metar.replace('KSFO', id)))));
  assert.ok(restarted.stats.bytes <= 14); assert.ok(restarted.stats.bytes >= 0);
  assert.ok((await readdir(path)).length <= 2);
});

test('restart uses the matched route limit for wind archives and ignores larger limits in saved metadata', async t => {
  const options = { directory: await directory(t), maxBytes: 40 * 1024 * 1024, load: async () => assert.fail('Unexpected source read') };
  const archive = resourceFor(`/api/weather/grids/winds/${WEATHER_NOW}-0-p800-${'a'.repeat(64)}.zwb`);
  const catalog = resourceFor('/api/weather/grids/winds.json');
  const body = Buffer.alloc(16 * 1024 * 1024 + 1, 42);
  const value = { body, checkedAt: Date.now(), sha256: digest(body), status: 200, headers: {} };
  const cache = new WeatherCache(options); await cache.restore();
  await cache.put(archive, value);
  const oversized = body.subarray(0, catalog.maxBytes + 1);
  await cache.put({ ...catalog, maxBytes: archive.maxBytes }, { ...value, body: oversized, sha256: digest(oversized) });
  const restored = new WeatherCache(options); await restored.restore({ deferPruning: true });
  assert.ok(await restored.check(archive));
  assert.equal(restored.has(catalog), false);
});

test('transient file errors preserve intact cache entries and allow verification to retry', async t => {
  const options = { directory: await directory(t), maxBytes: 1024, load: async () => assert.fail('Unexpected source read') };
  const cache = new WeatherCache(options), resource = resourceFor(metar);
  await cache.restore(); await cache.put(resource, payload());
  const handle = await open(join(options.directory, (await readdir(options.directory))[0]!), 'r');
  const prototype = Object.getPrototypeOf(handle) as FileHandle;
  await handle.close();
  const unavailable = () => { throw Object.assign(new Error('Temporary read failure'), { code: 'EIO', syscall: 'read' }); };
  const stat = t.mock.method(prototype, 'stat', unavailable);
  await new WeatherCache(options).restore();
  stat.mock.restore();
  const restarted = new WeatherCache(options); await restarted.restore();
  assert.ok(restarted.has(resource));
  for (const method of ['createReadStream', 'read', 'stat'] as const) {
    const failure = t.mock.method(prototype, method, unavailable);
    if (method === 'read') assert.equal(await restarted.read(resource), undefined);
    else assert.equal(await restarted.check(resource), false);
    failure.mock.restore();
    assert.ok(await restarted.check(resource), method);
  }
});

test('failed unlink cannot resurrect a rejected source or charge its space to a newer version', async t => {
  const logs: string[] = [], options = { directory: await directory(t), maxBytes: 1024, maxEntries: 2, log: (s: string) => logs.push(s),
    load: async () => assert.fail('Unexpected source read') };
  const cache = new WeatherCache(options), resource = resourceFor(metar), rejected = payload('old');
  await cache.restore(); await cache.put(resource, rejected);
  const other = resourceFor(metar.replace('KSFO', 'KSQL')), good = payload('good');
  await cache.put(other, good);
  const reader = await cache.open(resource); assert.ok(reader);
  t.after(() => reader.handle.close());
  const denied = t.mock.method(fs, 'unlink', async () => { throw Object.assign(new Error('Denied'), { code: 'EACCES', syscall: 'unlink' }); });
  syncBuiltinESMExports();
  try {
    await cache.reject(resource, rejected, new HttpError(502, 'Rejected', 30));
    assert.equal(cache.has(resource), false);
    assert.equal(cache.stats.bytes, rejected.body.length + good.body.length, 'unremoved bytes stay charged');
    assert.equal(cache.stats.pendingRemovals, 1);
    assert.ok(logs.some(message => message.includes('Denied')));
    const bytes = Buffer.alloc(reader.length);
    await reader.handle.read(bytes, 0, bytes.length, reader.offset);
    assert.deepEqual(bytes, rejected.body, 'readers already holding an offset can finish');
    await assert.rejects(cache.put(resource, payload('replacement')), { status: 507 });
    assert.ok(cache.has(other), 'blocked cleanup cannot displace other good entries');
  } finally { denied.mock.restore(); syncBuiltinESMExports(); }
  const restarted = new WeatherCache(options); await restarted.restore();
  assert.equal(restarted.has(resource), false, 'a failed deletion must not undo quarantine');
  const current = payload('newer');
  await cache.put(resource, current);
  assert.equal(cache.stats.bytes, current.body.length + good.body.length);
  assert.equal(cache.stats.pendingRemovals, 0);
  assert.equal((await cache.read(resource))?.sha256, current.sha256);
});

test('warmer presence checks reuse authentication until raw or compressed file metadata changes', async t => {
  const path = await directory(t), resource = resourceFor('/api/weather/advisories/cwa.json');
  const options = { directory: path, maxBytes: 100_000, load: async () => { throw new Error('No upstream acquisition'); } };
  const cache = new WeatherCache(options); await cache.restore();
  const content = payload('weather'.repeat(1000)); await cache.put(resource, content);
  const handle = await open(join(path, (await readdir(path))[0]!), 'r');
  const prototype = Object.getPrototypeOf(handle) as FileHandle, stream = prototype.createReadStream;
  await handle.close();
  const reads = t.mock.method(prototype, 'createReadStream', function (this: FileHandle, ...args: Parameters<FileHandle['createReadStream']>) {
    return stream.apply(this, args);
  });
  for (let i = 0; i < 4; i++) assert.equal(await cache.check(resource), true);
  assert.equal(reads.mock.callCount(), 1, 'unchanged generations only check file metadata');
  const restarted = new WeatherCache(options); await restarted.restore();
  assert.equal(await restarted.check(resource), true); assert.equal(reads.mock.callCount(), 2);
  for (const encoding of ['gzip', 'raw'] as const) {
    if (encoding === 'raw') await restarted.put(resource, content);
    const saved = await restarted.open(resource, encoding === 'gzip'); assert.ok(saved);
    assert.equal(saved.gzip, encoding === 'gzip'); await saved.handle.close();
    const file = await open(saved.entry.file, 'r+');
    try {
      await file.write(Buffer.from([0]), 0, 1, saved.offset);
      const changed = new Date(Date.now() + 2000); await file.utimes(changed, changed);
    } finally { await file.close(); }
    assert.equal(await restarted.check(resource), false, `same-length ${encoding} damage is rejected`);
  }
  await restarted.put(resource, content);
  const saved = await restarted.open(resource); assert.ok(saved); await saved.handle.close();
  await rm(saved.entry.file); assert.equal(await restarted.check(resource), false);
});

test('expiry cleanup reclaims unused data below capacity and preserves retained generations', async t => {
  let now = Date.now();
  const cache = new WeatherCache({ directory: await directory(t), maxBytes: 1024 * 1024, maxEntries: 100,
    now: () => now, load: async () => { throw new Error('No upstream acquisition'); } });
  await cache.restore();
  const expired = resourceFor(metar), retained = resourceFor(metar.replace('KSFO', 'KOAK'));
  const fresh = resourceFor('/api/weather/grids/clouds.json');
  const value = { ...payload(), checkedAt: now };
  await cache.put(expired, value); await cache.put(retained, value); await cache.put(fresh, value);
  cache.retain([retained.key]);
  now += 60_000;
  await cache.put(fresh, { ...value, checkedAt: now });
  assert.equal(cache.storedSize(expired), 0);
  assert.equal(cache.storedSize(retained), value.body.length, 'expiry does not remove protected generations');
  assert.equal(cache.stats.entries, 2);
  assert.equal(cache.stats.expiredRemovals, 1); assert.equal(cache.stats.capacityEvictions, 0);
  cache.retain([]); now += 60_000;
  await cache.put(fresh, { ...value, checkedAt: now });
  assert.equal(cache.stats.entries, 1);
  assert.equal(cache.stats.expiredRemovals, 2); assert.equal(cache.stats.capacityEvictions, 0);
});

test('server applies entry budgets independently of bytes and reports capacity eviction', async t => {
  const app = await createInfoServer({ directory: await directory(t), maxBytes: 1024 * 1024, maxEntries: 2,
    startUpdates: false, fetch: async () => { throw new Error('No upstream acquisition'); } });
  t.after(() => app.close());
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address(); assert.ok(address && typeof address === 'object');
  const resources = ['KSFO', 'KOAK', 'KSQL'].map(id => resourceFor(metar.replace('KSFO', id)));
  app.cache.retain([resources[0]!.key]);
  for (const resource of resources) await app.cache.put(resource, payload());
  assert.equal(app.cache.has(resources[0]!), true, 'retained data survives pressure');
  assert.equal(app.cache.has(resources[1]!), false);
  assert.equal(app.cache.has(resources[2]!), true);
  const health = await (await fetch(`http://127.0.0.1:${address.port}/api/weather/healthz`)).json();
  assert.equal(health.notamSourceIssues, null, 'cold collection cannot claim zero source issues');
  const { products, publicationWait, capacityTrims, ...totals } = health.cache;
  assert.deepEqual(totals, { entries: 2, pendingRemovals: 0, bytes: 14, updating: 0, maxBytes: 1024 * 1024, maxEntries: 2,
    expiredRemovals: 0, capacityEvictions: 1 });
  assert.equal(capacityTrims, 1);
  assert.equal(publicationWait.count, 3); assert.equal(publicationWait.active, 0);
  assert.deepEqual(products.metar, { entries: 2, bytes: 14, loads: 0, loadFailures: 0, expiredRemovals: 0, capacityEvictions: 1 });
  app.cache.retain(resources.map(resource => resource.key));
  await assert.rejects(app.cache.put(resourceFor(metar.replace('KSFO', 'KHWD')), payload()), { status: 507 });
  assert.equal(app.cache.stats.entries, 2, 'an overfull protected set fails without evicting published data');
});

test('capacity cleanup amortizes eviction while preserving retained and recently read entries', async t => {
  const cache = new WeatherCache({ directory: await directory(t), maxBytes: 1024 * 1024, maxEntries: 100, load: async () => assert.fail('No acquisition') });
  await cache.restore();
  const resources = Array.from({ length: 120 }, (_, i) => resourceFor(`/api/weather/metars.geojson?ids=K${String(i).padStart(3, '0')}`));
  cache.retain(resources.slice(0, 5).map(r => r.key));
  for (const resource of resources.slice(0, 100)) await cache.put(resource, payload());
  await cache.get(resources[5]!);
  for (const resource of resources.slice(100)) await cache.put(resource, payload());
  assert.ok(resources.slice(0, 6).every(r => cache.has(r)), 'retention and a recent read protect the old entries');
  assert.equal(cache.has(resources[6]!), false);
  assert.ok(cache.stats.entries <= 100 && cache.stats.entries >= 95);
  assert.ok(cache.stats.capacityTrims < 10, 'headroom avoids rescanning for every write');
  assert.equal(cache.stats.products.metar!.entries, cache.stats.entries);
  assert.equal(cache.stats.products.metar!.bytes, cache.stats.bytes);
  assert.equal(cache.stats.products.metar!.capacityEvictions, cache.stats.capacityEvictions);
});

for (const persistenceFails of [false, true]) test(`cache rejects reports that expire while persistence ${persistenceFails ? 'fails' : 'succeeds'}`, async t => {
  let now = WEATHER_NOW;
  const resource = resourceFor(metar), value = { ...payload(), checkedAt: now };
  const cache = new WeatherCache({ directory: await directory(t), maxBytes: 1024, now: () => now, load: async () => value });
  await cache.restore();
  const put = cache.put.bind(cache);
  t.mock.method(cache, 'put', async (...args: Parameters<typeof put>) => {
    now += resource.ttl;
    if (persistenceFails) throw new Error('Disk unavailable');
    await put(...args);
  });
  await assert.rejects(cache.get(resource), { status: 503 });
  assert.equal(await cache.open(resource), undefined);
  assert.equal(cache.stats.products.metar!.loads, 1);
  assert.equal(cache.stats.products.metar!.loadFailures, 1);
});

test('background cache reads reject appended bytes instead of reading an unbounded file', async t => {
  let calls = 0;
  const path = await directory(t), resource = resourceFor(metar);
  const cache = new WeatherCache({ directory: path, maxBytes: 4096, load: async () => { calls++; return payload(); } });
  await cache.restore(); await cache.get(resource);
  const saved = await cache.open(resource); assert.ok(saved); await saved.handle.close();
  const file = await open(saved.entry.file, 'a');
  try { await file.writeFile(Buffer.alloc(8192)); } finally { await file.close(); }
  assert.equal((await cache.get(resource)).body.toString(), 'weather');
  assert.equal(calls, 2, 'even an intact prefix cannot authenticate an oversized saved file');
});

test('restart rejects damaged cache metadata before accepting a saved response', async t => {
  for (const change of [{ headers: null }, { headers: { 'content-type': 'text/plain\r\ninvalid' } }, { status: 999 },
    { resource: { ...resourceFor(metar), key: '/api/weather/grids/winds.json' } },
    { resource: { ...resourceFor('/api/weather/grids/winds.json'), key: '/api/weather/grids/clouds.json' } },
    { resource: { ...resourceFor(metar), ttl: null } }]) {
    const path = await directory(t), { body, ...response } = payload();
    const metadata = Buffer.from(JSON.stringify({ resource: resourceFor(metar), ...response, bytes: body.length, ...change }));
    const prefix = Buffer.alloc(4); prefix.writeUInt32BE(metadata.length);
    await writeFile(join(path, 'a.cache'), Buffer.concat([prefix, metadata, body]));
    let calls = 0;
    const cache = new WeatherCache({ directory: path, maxBytes: 4096, load: async () => { calls++; return payload(); } });
    await cache.restore();
    assert.equal(cache.stats.entries, 0);
    assert.deepEqual(await readdir(path), []);
    assert.equal((await cache.get(resourceFor(metar))).hit, false);
    assert.equal(calls, 1);
  }
});

test('optional persistence never bypasses response size, checksum or freshness validation', async t => {
  const resource = resourceFor(metar), now = Date.now();
  for (const value of [payload('x'.repeat(resource.maxBytes + 1)), { ...payload(), sha256: '0'.repeat(64) },
    { ...payload(), checkedAt: now + 1 }, { ...payload(), checkedAt: now - resource.ttl }]) {
    const cache = new WeatherCache({ directory: await directory(t), maxBytes: 4, now: () => now, load: async () => value });
    await cache.restore();
    await assert.rejects(cache.get(resource), HttpError);
    assert.equal(cache.stats.entries, 0);
  }
  const value = { ...payload(), checkedAt: now };
  const cache = new WeatherCache({ directory: await directory(t), maxBytes: 4, now: () => now, load: async () => value });
  await cache.restore();
  assert.deepEqual((await cache.get(resource)).body, value.body, 'valid data remains usable when only persistence fails');
  assert.equal(cache.stats.entries, 0);
});

test('expired source data refreshes; failed updates never extend freshness or serve expired success', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
  const path = await directory(t); let calls = 0, fail = false;
  const cache = new WeatherCache({ directory: path, maxBytes: 1000, load: async () => {
    calls++; if (fail) throw new HttpError(503, 'offline', 30);
    return payload();
  } });
  await cache.restore();
  const resource = resourceFor(metar);
  await cache.get(resource);
  t.mock.timers.tick(31_000); await cache.get(resource);
  assert.equal(calls, 2);
  const checkedAt = (await cache.get(resource)).checkedAt;
  fail = true; t.mock.timers.tick(30_000);
  await assert.rejects(cache.get(resource), { status: 503 });
  await assert.rejects(cache.get(resource), { status: 503 });
  assert.equal(calls, 3);
  const restarted = new WeatherCache({ directory: path, maxBytes: 1000, load: async () => { throw new HttpError(502, 'offline'); } });
  await restarted.restore(); assert.equal(restarted.stats.entries, 0);
  assert.equal(checkedAt, WEATHER_NOW + 31_000);
});

test('IFI ranges use the index identity, preserve bytes and never cache a full-file or wrong-range reply', async t => {
  let reads = 0;
  const body = grib(), hash = digest(Buffer.from(indexBody));
  const app = await http(t, async (input, init) => {
    if (String(input).endsWith('.idx')) return new Response(indexBody);
    reads++; assert.equal(new Headers(init?.headers).get('range'), 'bytes=0-31');
    return new Response(new Uint8Array(body), { status: 206, headers: { 'Content-Range': 'bytes 0-31/32', 'Content-Length': '32' } });
  });
  for (let i = 0; i < 2; i++) {
    const response = await app.cache.get(modelResource(icing, 'bytes=0-31', hash));
    assert.equal(response.status, 206); assert.equal(response.headers['content-range'], 'bytes 0-31/32');
    assert.deepEqual(response.body, body);
  }
  assert.equal(reads, 1);
  await assert.rejects(app.cache.get(modelResource(icing, 'bytes=0-31', 'a'.repeat(64))), { status: 409 });
  assert.equal(reads, 1);
  for (const [status, contentRange] of [[200, 'bytes 0-31/32'], [206, 'bytes 1-32/33']] as const) {
    const upstream = createUpstream({ signal, spacing: 0, fetch: async () => new Response(new Uint8Array(body), { status, headers: { 'Content-Range': contentRange } }) });
    await assert.rejects(upstream(modelResource(icing, 'bytes=0-31')), { status: 502 });
  }
});

test('adjacent IFI records share bounded downloads without crossing gaps or source identities', () => {
  const first = { path: icing, indexHash: 'a'.repeat(64), start: 0, end: 31 };
  const second = { ...first, start: 32, end: 63 };
  const gap = { ...first, start: 96, end: 127 };
  const changed = { ...second, indexHash: 'b'.repeat(64) };
  const last = { path: icing, indexHash: first.indexHash, start: 128 };
  const records = [last, changed, first, gap, second, first];
  const blocks = sourceBlocks(records), get = (record: typeof records[number]) => blocks.get(sourceRecordKey(record))!;
  assert.equal(get(first), get(second));
  assert.equal(get(first).resource.range, 'bytes=0-63');
  assert.equal(get(first).resource.multipleGribs, true);
  assert.equal(get(gap).resource.range, 'bytes=96-127');
  assert.notEqual(get(second), get(changed));
  assert.equal(get(last).resource.range, 'bytes=128-');
  assert.equal(new Set(blocks.values()).size, 4);
  const large = [0, 4, 8].map(start => ({ ...first, start: start * 1024 * 1024, end: (start + 4) * 1024 * 1024 - 1 }));
  const ranges = [...new Set(sourceBlocks(large).values())].map(block => block.resource.range);
  assert.deepEqual(ranges, ['bytes=0-8388607', 'bytes=8388608-12582911']);
});

test('combined GRIB ranges validate every message boundary and remain strict for single records', async () => {
  let body = Buffer.concat([grib(), grib()]);
  const upstream = createUpstream({ signal, spacing: 0, fetch: async () => new Response(new Uint8Array(body), {
    status: 206, headers: { 'Content-Range': 'bytes 0-63/64' },
  }) });
  const resource = modelResource(icing, 'bytes=0-63');
  await assert.rejects(upstream(resource), InvalidForecastSourceError);
  assert.deepEqual((await upstream({ ...resource, multipleGribs: true })).body, body);
  for (const offset of [32, 39, 47, 60]) {
    body = Buffer.concat([grib(), grib()]); body[offset] = 0;
    await assert.rejects(upstream({ ...resource, multipleGribs: true }), InvalidForecastSourceError);
  }
});

test('G-AIRMET refresh reads one atomic package and retains freezing lines and heights across independent cycles', async () => {
  const urls: string[] = []; let mixed = false;
  const upstream = createUpstream({ signal, spacing: 0, fetch: async input => {
    urls.push(String(input));
    return gairmetResponse([0, 3, 6, 9, 12].map(hour => advisorySource('gairmet', hour, WEATHER_NOW + (mixed && hour === 9 ? 3_600_000 : 0))));
  } });
  const resource = advisoryResource('gairmet');
  const data = JSON.parse((await upstream(resource)).body.toString());
  assert.equal(data.length, 5); assert.deepEqual(urls, ['https://aviationweather.gov/data/cache/gairmets.cache.xml.gz']);
  assert.equal(data[4].features[1].geometry.type, 'LineString');
  assert.equal(data[4].features[1].properties.level, '120');
  mixed = true; const overlap = JSON.parse((await upstream(resource)).body.toString());
  assert.equal(overlap.flatMap((c: { features: unknown[] }) => c.features).length, 10);
  assert.equal(Date.parse(overlap[3].features[0].properties.validTime), WEATHER_NOW + 10 * 3_600_000);
});

test('gateway serves and caches the complete CWA family when AWC omits a hazard classification', async t => {
  let calls = 0;
  const app = await http(t, async input => {
    assert.equal(new URL(String(input)).pathname, '/api/data/cwa');
    calls++;
    return Response.json(cwaNullHazard);
  }, () => Date.parse(cwaNullHazard.features[0]!.properties.validTimeFrom));
  const response = await fetch(app.origin + '/api/weather/advisories/cwa.json');
  assert.equal(response.status, 200);
  const snapshot: unknown = await response.json();
  assert.ok(isAwcAdvisorySnapshot(snapshot));
  assert.deepEqual(snapshot.advisories.map(a => [a.issuer, a.hazard]), [['ZHU', 'UNK'], ['ZKC', 'TS']]);
  const cached = await fetch(app.origin + '/api/weather/advisories/cwa.json');
  assert.equal(cached.status, 200);
  assert.equal(cached.headers.get('x-weather-cache'), 'HIT');
  assert.deepEqual(await cached.json(), snapshot);
  assert.equal(calls, 1);
});

test('gateway publishes and caches an implicitly closed CWA with its complete outline and raw evidence', async t => {
  let calls = 0;
  const app = await http(t, async () => { calls++; return Response.json(cwaOpenRing.collection); }, () => cwaOpenRing.checkedAt);
  const response = await fetch(app.origin + '/api/weather/advisories/cwa.json');
  assert.equal(response.status, 200);
  const snapshot: unknown = await response.json();
  assert.ok(isAwcAdvisorySnapshot(snapshot));
  assert.equal(snapshot.schemaVersion, 1); assert.equal(snapshot.issues, undefined);
  assert.equal(snapshot.advisories.length, 1);
  const notice = snapshot.advisories[0]!, raw = cwaOpenRing.collection.features[0]!;
  assert.deepEqual(JSON.parse(notice.sourceGeometry!), raw.geometry);
  assert.deepEqual(notice.outlineGeometry, { type: 'LineString',
    coordinates: [...raw.geometry.coordinates[0]!, raw.geometry.coordinates[0]![0]!] });
  assert.deepEqual(await (await fetch(app.origin + '/api/weather/advisories/cwa.json')).json(), snapshot);
  assert.equal(calls, 1, 'viewer reads reuse the prepared snapshot');
});

test('upstream revalidation obtains changed source bytes while local reuse and request sharing remain bounded', async t => {
  let now = WEATHER_NOW, revision = 1, intermediaryRevision = 1, calls = 0;
  const load = createUpstream({ signal, spacing: 0, now: () => now, fetch: async (_input, init) => {
    calls++;
    if (new Headers(init?.headers).get('cache-control') === 'no-cache') intermediaryRevision = revision;
    return Response.json({ revision: intermediaryRevision });
  } });
  const url = 'https://aviationweather.gov/api/data/progchart';
  const resource: Resource = { key: url, url, kind: 'surface', upstream: 'awc', ttl: 300_000,
    maxBytes: 16 * 1024, revalidate: true };
  const cache = new WeatherCache({ directory: await directory(t), maxBytes: 64 * 1024, now: () => now, load });
  await cache.restore();
  const first = await cache.get(resource, 150_000);
  revision = 2; now += 1000;
  assert.deepEqual((await cache.get(resource, 150_000)).body, first.body);
  assert.equal(calls, 1, 'revalidation does not bypass local source cadence');
  now += 150_000;
  const refreshed = await Promise.all(Array.from({ length: 3 }, () => cache.get(resource, 150_000)));
  for (const value of refreshed) {
    assert.deepEqual(JSON.parse(value.body.toString()), { revision: 2 });
    assert.equal(value.checkedAt, now);
  }
  assert.equal(calls, 2, 'shared consumers make one source acquisition');
  assert.notEqual(refreshed[0]!.sha256, first.sha256);
});

test('rejected source observations share bounded recovery and cannot invalidate a newer replacement', async t => {
  let now = WEATHER_NOW, calls = 0;
  const url = 'https://aviationweather.gov/api/data/progchart';
  const resource: Resource = { key: url, url, kind: 'surface', upstream: 'awc', ttl: 300_000, maxBytes: 16 * 1024 };
  const cache = new WeatherCache({ directory: await directory(t), maxBytes: 64 * 1024, now: () => now,
    load: async () => { calls++; return { ...payload(String(calls)), checkedAt: now }; } });
  await cache.restore();
  const rejected = await cache.get(resource);
  const cause = new HttpError(502, 'Rejected catalog generation', 30);
  await cache.reject(resource, rejected, cause);
  assert.equal(await cache.read(resource), undefined);
  now += 20_000;
  await cache.reject(resource, rejected, cause);
  await assert.rejects(cache.get(resource), /Rejected catalog/);
  assert.equal(calls, 1, 'duplicate consumers share the original retry deadline');
  now += 10_000;
  const recovered = await Promise.all(Array.from({ length: 4 }, () => cache.get(resource)));
  assert.equal(calls, 2); assert.ok(recovered.every(value => value.body.toString() === '2'));
  await cache.reject(resource, rejected, cause);
  assert.equal((await cache.get(resource)).body.toString(), '2', 'late rejection cannot discard a replacement');
  const next = { ...recovered[0]!, checkedAt: now + 1000 };
  now += 1000;
  const publication = cache.put(resource, next);
  await cache.reject(resource, recovered[0]!, cause); await publication;
  assert.equal((await cache.get(resource)).checkedAt, now, 'same bytes rechecked later have a distinct acquisition identity');
  assert.equal(calls, 2);
});

test('only METAR/TAF reports accept 204; advisory emptiness requires a complete GeoJSON document', async () => {
  const upstream = createUpstream({ signal, spacing: 0, fetch: async () => new Response(null, { status: 204 }) });
  assert.deepEqual(JSON.parse((await upstream(resourceFor(metar))).body.toString()), collection);
  assert.deepEqual(JSON.parse((await upstream(resourceFor('/api/weather/tafs.json?ids=KSFO'))).body.toString()), []);
  for (const product of ['sigmet', 'cwa'] as const) {
    const resource = advisoryResource(product);
    await assert.rejects(upstream(resource), { status: 502 });
    const empty = createUpstream({ signal, spacing: 0, fetch: async () => Response.json(collection) });
    assert.deepEqual(JSON.parse((await empty(resource)).body.toString()), collection);
  }
  let missing = true;
  const packageUpstream = createUpstream({ signal, spacing: 0, fetch: async () => {
    return missing ? new Response(null, { status: 204 })
      : gairmetResponse([0, 3, 6, 9, 12].map(hour => hour === 6 ? collection : advisorySource('gairmet', hour)));
  } });
  await assert.rejects(packageUpstream(advisoryResource('gairmet')), { status: 502 });
  missing = false;
  const complete = JSON.parse((await packageUpstream(advisoryResource('gairmet'))).body.toString());
  assert.equal(complete.length, 5); assert.deepEqual(complete[2], collection);
});

test('composite reads refresh aging dependencies without extending timestamps or weakening the cache TTL', async t => {
  let now = WEATHER_NOW, calls = 0;
  const resource = resourceFor('/api/weather/tafs.json?ids=KSFO');
  const cache = new WeatherCache({ directory: await directory(t), maxBytes: 1024, now: () => now,
    load: async () => { calls++; return { ...payload(), checkedAt: now }; } });
  await cache.restore(); await cache.get(resource);
  now += 59_000;
  assert.equal((await cache.get(resource)).checkedAt, WEATHER_NOW);
  const refreshed = await Promise.all([cache.get(resource, 30_000), cache.get(resource, 30_000)]);
  assert.equal(calls, 2);
  for (const result of refreshed) assert.equal(result.checkedAt, now);
  now += 20_000;
  assert.equal((await cache.get(resource, 30_000)).checkedAt, WEATHER_NOW + 59_000);
  assert.equal(calls, 2);
  now += 40_000;
  assert.equal((await cache.get(resource, 120_000)).checkedAt, now);
  assert.equal(calls, 3, 'a caller cannot extend the resource TTL');
});

test('rate limits apply across requests and malformed upstream data cannot become cache hits', async () => {
  let calls = 0;
  const upstream = createUpstream({ signal, spacing: 0, fetch: async () => { calls++; return new Response('', { status: 429, headers: { 'Retry-After': '60' } }); } });
  await assert.rejects(upstream(resourceFor(metar)), { status: 503, retryAfter: 60 });
  await assert.rejects(upstream(resourceFor(metar.replace('KSFO', 'KOAK'))), { status: 503 });
  assert.equal(calls, 1);
  for (const body of ['<html>error</html>', '{"type":"FeatureCollection","features":[],"exceededTransferLimit":true}',
    JSON.stringify({ type: 'FeatureCollection', features: Array.from({ length: 400 }, () => ({})) })]) {
    await assert.rejects(createUpstream({ signal, spacing: 0, fetch: async () => new Response(body) })(resourceFor(metar)), { status: 502 });
  }
  await assert.rejects(createUpstream({ signal, spacing: 0, fetch: async () => new Response('not an index') })(modelResource(icing + '.idx')), { status: 502 });
});

test('report acquisition validates METAR and TAF records without rewriting valid source fields', async () => {
  const metarValue = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-122, 37] },
    properties: { icaoId: 'KSFO', rawOb: 'KSFO 222056Z 28010KT 10SM CLR 20/10 A2992', extraSourceField: 'retained' } }] };
  const tafValue = [{ icaoId: 'KSFO', issueTime: '2026-09-22T20:00:00Z', validTimeFrom: 1790107200,
    validTimeTo: 1790193600, rawTAF: 'TAF KSFO 222000Z 2220/2320 28010KT P6SM SKC', fcsts: [], extraSourceField: 'retained' }];
  for (const [path, value] of [[metar, metarValue], ['/api/weather/tafs.json?ids=KSFO', tafValue]] as const) {
    const body = JSON.stringify(value);
    const saved = await createUpstream({ signal, spacing: 0, fetch: async () => new Response(body) })(resourceFor(path));
    assert.equal(saved.body.toString(), body);
  }
  for (const value of [{ ...metarValue, features: [{}] }, { ...metarValue, features: [{ ...metarValue.features[0], geometry: null }] }]) {
    await assert.rejects(createUpstream({ signal, spacing: 0, fetch: async () => Response.json(value) })(resourceFor(metar)),
      { status: 502, message: 'Invalid upstream weather reports' });
  }
  for (const value of [[{}], [{ ...tafValue[0], rawTAF: null }], [{ ...tafValue[0], fcsts: [{}] }]]) {
    await assert.rejects(createUpstream({ signal, spacing: 0, fetch: async () => Response.json(value) })(resourceFor('/api/weather/tafs.json?ids=KSFO')),
      { status: 502, message: 'Invalid upstream weather reports' });
  }
});

test('weather honors long numeric and HTTP-date source backoffs across unrelated queries', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
  t.mock.method(performance, 'now', () => Date.now());
  for (const mode of ['seconds', 'date']) {
    let calls = 0;
    const retry = mode === 'seconds' ? '3600' : new Date(Date.now() + 3600_000).toUTCString();
    const upstream = createUpstream({ signal, spacing: 0, fetch: async () => ++calls === 1
      ? new Response('', { status: 429, headers: { 'Retry-After': retry } }) : Response.json(collection) });
    await assert.rejects(upstream(resourceFor(metar)), { status: 503, retryAfter: 3600 });
    t.mock.timers.tick(301_000);
    await assert.rejects(upstream(resourceFor(metar.replace('KSFO', 'KOAK'))), { status: 503, retryAfter: 3299 });
    assert.equal(calls, 1, 'five minutes must not release a longer source-requested backoff');
    t.mock.timers.tick(3299_000);
    assert.equal((await upstream(resourceFor(metar))).status, 200);
    assert.equal(calls, 2);
  }
});

test('oversized Retry-After values cannot overflow into immediate source retries', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
  let calls = 0;
  const upstream = createUpstream({ signal, spacing: 0, fetch: async () => {
    calls++; return new Response('', { status: 503, headers: { 'Retry-After': '9'.repeat(400) } });
  } });
  await assert.rejects(upstream(resourceFor(metar)), (error: unknown) => error instanceof HttpError &&
    Number.isSafeInteger(error.retryAfter) && error.retryAfter > 86400);
  t.mock.timers.tick(86400_000);
  await assert.rejects(upstream(resourceFor(metar)), { status: 503 });
  assert.equal(calls, 1);
});
