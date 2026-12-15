import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tsImport } from 'tsx/esm/api';
import { isNativeManifest, type NativeManifest, type NativeFrame } from '../src/layers/weather-awc/grids/native-source';
import { gridKey, gridCell } from '../src/layers/weather-awc/grids/format';
import { inflatePacked, unpackGrid, readBand } from '../src/layers/weather-awc/grids/packed';
import { GRID_BELOW_GROUND, GRID_MISSING, isAwcAdvisorySnapshot } from '@zlayer/contracts';
import { digest } from '../tools/info-server/upstream';
import { windBlockGroups, windBlockGeometry, windBlockKey, windBlockPath, decodeWindBlock } from '../src/layers/weather-awc/grids/wind-blocks';

// Query-bearing tsx module URLs must still select the TypeScript CPU worker
// rather than a nonexistent built entry.
const { fixtureWeather } = await tsImport(new URL('./fixtures/info-server.ts', import.meta.url).href, import.meta.url) as typeof import('./fixtures/info-server');

const artifact = (manifest: NativeManifest, frame: NativeFrame) => {
  const level = frame.heightAglM ? `agl${frame.heightAglM}` : frame.pressureHpa ? `p${frame.pressureHpa}` : frame.altitudeFtMsl ?? 0;
  return `/api/weather/grids/${manifest.product}/${manifest.runTime}-${(frame.validTime - manifest.runTime) / 3600000}-${level}-${digest(Buffer.from(gridKey(manifest, frame)))}.zwp.gz`;
};
function gate<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test('each conversion shares one authenticated disk read per source block without retaining bodies between jobs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'zlayer-source-reuse-')), app = await fixtureWeather(directory);
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const manifest = JSON.parse((await app.processing.catalog('clouds')).body.toString()) as NativeManifest;
  const frame = manifest.frames[1]!, first = await app.processing.forecast(manifest, frame);
  const read = app.cache.read; let blocks = 0;
  t.mock.method(app.cache, 'read', async (...args: Parameters<typeof read>) => {
    const payload = await read.apply(app.cache, args);
    if (payload && args[0].kind === 'range') blocks++;
    return payload;
  });
  for (let count = 1; count <= 2; count++) {
    assert.deepEqual((await app.processing.forecast(manifest, frame)).body, first.body);
    assert.equal(blocks, count, 'five fields share one block read, and a later job authenticates again');
  }
});

test('server shares forecast preparation, retains exact values and reuses saved results after restart', { timeout: 60_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'zlayer-prepared-'));
  let rawReads = 0, app = await fixtureWeather(directory, { onRaw: () => { rawReads++; } });
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  async function listen() {
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const address = app.server.address(); assert.ok(address && typeof address === 'object');
    return `http://127.0.0.1:${address.port}`;
  }
  let origin = await listen();
  await app.warmAdvisories();
  for (const product of ['gairmet', 'sigmet', 'cwa']) {
    const response = await fetch(`${origin}/api/weather/advisories/${product}.json`);
    assert.equal(response.status, 200);
    const value: unknown = await response.json(); assert.ok(isAwcAdvisorySnapshot(value));
    assert.equal(value.product, product);
    if (product === 'gairmet') assert.equal(value.frameTimes.length, 5);
  }
  const clouds = await app.warmForecast('clouds', manifest => [manifest.frames[1]!]);
  assert.ok(isNativeManifest(clouds)); assert.equal(rawReads, 1, 'one combined HRRR block serves all five cloud fields');
  const path = artifact(clouds, clouds.frames[1]!);
  const responses = await Promise.all(Array.from({ length: 4 }, () => fetch(origin + path)));
  const sourceTime = responses[0]!.headers.get('x-weather-checked-at');
  let compressed: ArrayBuffer | undefined;
  for (const response of responses) {
    assert.equal(response.status, 200, await response.clone().text().then(t => t.slice(0, 200)));
    const bytes = await response.arrayBuffer();
    assert.equal(digest(new Uint8Array(bytes)), response.headers.get('x-weather-sha256'));
    compressed ??= bytes;
  }
  assert.equal(rawReads, 1, 'HTTP readers use prepared files without more source acquisition');
  const bands = unpackGrid(await inflatePacked(compressed!, clouds), clouds), cell = gridCell(clouds, -100, 38)!;
  assert.equal(readBand(bands[0]!)(cell), 75);
  const warm = await fetch(origin + path); await warm.arrayBuffer(); assert.equal(warm.headers.get('x-weather-cache'), 'HIT');
  assert.equal(warm.headers.get('x-weather-checked-at'), sourceTime);
  const wrong = await fetch(origin + path.replace(/-[a-f0-9]{64}\.zwp/, '-' + '0'.repeat(64) + '.zwp'));
  assert.equal(wrong.status, 404); await wrong.arrayBuffer(); assert.equal(rawReads, 1);
  const beforeIcing = rawReads;
  const icing = await app.warmForecast('icing', manifest => manifest.frames.filter(frame =>
    frame.validTime === manifest.runTime + 3600000 && [500, 8000].includes(frame.altitudeFtMsl!)));
  assert.ok(isNativeManifest(icing));
  assert.equal(rawReads - beforeIcing, 2, 'one combined IFI block and one terrain record serve both altitudes');
  for (const altitude of [500, 8000]) {
    const frame = icing.frames.find(f => f.validTime === icing.runTime + 3600000 && f.altitudeFtMsl === altitude)!;
    const response = await fetch(origin + artifact(icing, frame)); assert.equal(response.status, 200);
    const bands = unpackGrid(await inflatePacked(await response.arrayBuffer(), icing), icing);
    assert.deepEqual(bands.map(b => readBand(b)(cell)), altitude === 500 ? [GRID_BELOW_GROUND, GRID_BELOW_GROUND, GRID_BELOW_GROUND] : [70, 3, .25]);
  }
  const winds = await app.warmForecast('winds', manifest => manifest.frames.filter(frame =>
    frame.validTime === manifest.runTime + 3600000 && (frame.heightAglM === 10 || [850, 500].includes(frame.pressureHpa!))), true);
  assert.ok(isNativeManifest(winds));
  for (const pressure of [850, 500]) {
    const frame = winds.frames.find(frame => frame.validTime === winds.runTime + 3600000 && frame.pressureHpa === pressure)!;
    const response = await fetch(origin + artifact(winds, frame)); assert.equal(response.status, 200);
    const bands = unpackGrid(await inflatePacked(await response.arrayBuffer(), winds), winds);
    assert.ok(Math.abs(readBand(bands[3]!)(cell) - 10) < .001);
    assert.ok(readBand(bands[0]!)(cell) > 0);
  }
  const surface = winds.frames.find(frame => frame.heightAglM === 10 && frame.validTime === winds.runTime + 3600000)!;
  const response = await fetch(origin + artifact(winds, surface)); assert.equal(response.status, 200);
  const surfaceBands = unpackGrid(await inflatePacked(await response.arrayBuffer(), winds), winds);
  const values = surfaceBands.map(band => readBand(band)(cell));
  assert.equal(values[0], 4950, '1,500 m model terrain plus 10 m, quantized to 10 ft MSL');
  const angle = Math.sin(38.5 * Math.PI / 180) * -2.5 * Math.PI / 180;
  assert.ok(Math.abs(values[1]! - (2 * Math.cos(angle) - Math.sin(angle)) * 1.943844) < .1);
  assert.ok(Math.abs(values[2]! - (-2 * Math.sin(angle) - Math.cos(angle)) * 1.943844) < .1);
  assert.equal(values[3], GRID_MISSING, 'no temperature is invented at the wind anchor');
  const group = windBlockGroups(winds).find(group => group.frames.some(frame => frame.validTime === surface.validTime && frame.pressureHpa === 850))!;
  const identity = digest(Buffer.from(windBlockKey(winds, group)));
  const blockPath = '/api/weather/grids/' + windBlockPath(winds, group, identity) + '/0.gz';
  const readsBeforeBlock = rawReads, blockResponse = await fetch(origin + blockPath), blockBytes = await blockResponse.arrayBuffer();
  assert.equal(blockResponse.status, 200);
  assert.equal(blockResponse.headers.get('x-weather-artifact'), `${identity}/0`);
  assert.equal(blockResponse.headers.get('x-weather-sha256'), digest(new Uint8Array(blockBytes)));
  const decoded = await decodeWindBlock(blockBytes, windBlockGeometry(winds.grid, 0), winds.fields, group.frames.length, false);
  assert.equal(decoded.levels.length, 4);
  const head = await fetch(origin + blockPath, { method: 'HEAD' });
  assert.equal(head.headers.get('content-length'), String(blockBytes.byteLength)); assert.equal((await head.arrayBuffer()).byteLength, 0);
  for (const [suffix, init, status] of [
    ['', { headers: { Range: 'bytes=0-1' } }, 400], ['?x=1', {}, 400],
  ] as const) {
    const invalid = await fetch(origin + blockPath + suffix, init); assert.equal(invalid.status, status); await invalid.arrayBuffer();
  }
  const absent = await fetch(origin + blockPath.replace('/0.gz', '/9999.gz'));
  assert.equal(absent.status, 404); await absent.arrayBuffer();
  assert.equal(rawReads, readsBeforeBlock, 'regional HTTP delivery cannot acquire or convert weather');
  await app.close();
  const before = rawReads;
  app = await fixtureWeather(directory, { onRaw: () => { rawReads++; } }); origin = await listen();
  const restored = await fetch(origin + path);
  assert.equal(restored.status, 200); assert.equal(restored.headers.get('x-weather-cache'), 'HIT');
  assert.equal(digest(new Uint8Array(await restored.arrayBuffer())), digest(new Uint8Array(compressed!)));
  assert.equal(rawReads, before);
  const restoredBlock = await fetch(origin + blockPath);
  assert.equal(restoredBlock.status, 200); assert.deepEqual(await restoredBlock.arrayBuffer(), blockBytes);
  assert.equal(rawReads, before, 'regional prepared bytes survive restart without acquiring sources');
});

test('forecast products prepare concurrently without publishing unfinished catalogs', { timeout: 20_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'zlayer-parallel-prepared-'));
  const cloudStarted = gate(), icingStarted = gate(), releaseCloud = gate();
  const app = await fixtureWeather(directory, { onRaw: async (_signal, path) => {
    if (path.includes('wrfsfcf01.grib2')) { cloudStarted.resolve(); await releaseCloud.promise; }
    if (path.includes('/dafs/')) icingStarted.resolve();
  } });
  t.after(async () => { releaseCloud.resolve(); await app.close(); await rm(directory, { recursive: true, force: true }); });
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address(); assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const first = app.warmForecast('clouds', manifest => [manifest.frames[1]!]);
  await cloudStarted.promise;
  const second = app.warmForecast('icing', manifest => [manifest.frames.find(frame => frame.altitudeFtMsl === 8000)!]);
  await icingStarted.promise;
  assert.equal((await fetch(origin + '/api/weather/grids/clouds.json')).status, 503, 'HTTP does not publish an unfinished catalog');
  releaseCloud.resolve();
  await Promise.all([first, second]);
  assert.equal((await fetch(origin + '/api/weather/grids/clouds.json')).status, 200);

});

test('HTTP catalog requests never start discovery or preparation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'zlayer-read-only-'));
  let rawReads = 0;
  const app = await fixtureWeather(directory, { onRaw: () => { rawReads++; } });
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address(); assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  for (const product of ['clouds', 'icing', 'winds']) {
    const response = await fetch(`${origin}/api/weather/grids/${product}.json`);
    assert.equal(response.status, 503); await response.arrayBuffer();
  }
  assert.equal(rawReads, 0);
  assert.equal(app.cache.stats.entries, 0, 'HTTP does not acquire source indexes');
  assert.equal(app.cache.stats.updating, 0, 'no all-altitude preparation runs in the background');
});
