import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { FlightWindPoint } from '@zlayer/domain';
import { GridClient } from '../src/layers/weather-awc/grids/client';
import { createRouteWindClient } from '../src/layers/weather-awc/grids/route-wind-client';
import type { ForecastManifest, ForecastFrame } from '../src/layers/weather-awc/grids/native-source';
import { interpolateWind } from '../src/layers/weather-awc/grids/loading';
import { gridFixture } from './fixtures/awc-grids';
import { WEATHER_NOW } from './fixtures/awc-advisories';

const signal = () => new AbortController().signal;
function fixture(t: TestContext) {
  const client = new GridClient('https://app.test/');
  const record = { manifest: gridFixture('winds').manifest, checkedAt: WEATHER_NOW, loading: false };
  t.mock.method(client, 'catalog', async () => record);
  const remember = t.mock.method(client, 'remember', async () => true);
  const load = t.mock.method(client, 'load', async (manifest: ForecastManifest, frame: ForecastFrame) => {
    const count = manifest.grid.width * manifest.grid.height;
    const high = frame.pressureHpa === 700, hour = (frame.validTime - manifest.runTime) / 3600_000;
    const values = Float32Array.from({ length: count * 4 }, (_, i) =>
      [(high ? 10000 : 4500), (high ? 30 : 10) + hour * 10 + i % count, -20, 0][Math.floor(i / count)]!);
    return { manifest, frame, values, byteLength: values.byteLength };
  });
  const point: FlightWindPoint = { coordinate: [-120, 37], altitudeFt: 6500, time: record.manifest.runTime };
  return { client, record, load, remember, point, sample: createRouteWindClient(client) };
}

test('cold and warm route columns do not wait for a map interpolation', async t => {
  const { sample, point, load, remember } = fixture(t);
  const first = await sample([point], signal());
  assert.equal(load.mock.callCount(), 2);
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const map = interpolateWind(signal(), async () => { enter(); await gate; });
  await entered;
  let settled = false;
  const warm = sample([{ ...point, altitudeFt: 7500 }], signal()).then(result => { settled = true; return result; });
  let cold: ReturnType<typeof sample> | undefined;
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, true, 'a cached route must not wait for the map job');
    const result = await warm;
    assert.ok(Math.abs(result.samples[0]!.eastKt - first.samples[0]!.eastKt - 20 * 1000 / 5500) < 1e-6);
    assert.equal(load.mock.callCount(), 2);
    assert.equal(remember.mock.callCount(), 1, 'solver iterations do not serialize the same offline catalog repeatedly');
    settled = false;
    cold = sample([{ ...point, coordinate: [-110, 37] }], signal()).then(result => { settled = true; return result; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, true, 'cold route inputs also proceed while the map holds its interpolation state');
    assert.ok((await cold).samples[0]);
    assert.equal(load.mock.callCount(), 4);
  } finally { release(); await map; await warm; await cold; }
});

test('concurrent cold queries share columns; new coordinates and source identities resample', async t => {
  const { sample, point, load, record } = fixture(t);
  const [first, second] = await Promise.all([sample([point], signal()), sample([point], signal())]);
  assert.deepEqual(second, first); assert.equal(load.mock.callCount(), 2);
  const moved = await sample([{ ...point, coordinate: [-110, 37] }], signal());
  assert.notEqual(moved.samples[0]!.eastKt, first.samples[0]!.eastKt);
  assert.equal(load.mock.callCount(), 4);
  record.manifest = gridFixture('winds', 2).manifest;
  await sample([{ ...point, coordinate: [-110, 37] }], signal());
  assert.equal(load.mock.callCount(), 6, 'a new source identity cannot reuse old columns');
  const [west, east] = await Promise.all([
    sample([{ ...point, coordinate: [-100, 37] }], signal()),
    sample([{ ...point, coordinate: [-90, 37] }], signal()),
  ]);
  // The fixture's east wind increases 1 kt per cell over 8 cells / 61°;
  // sampled columns retain Float32 precision.
  const difference = east.samples[0]!.eastKt - west.samples[0]!.eastKt;
  assert.ok(Math.abs(difference - 80 / 61) < 1e-5, `${difference} != ${80 / 61}`);
  assert.equal(load.mock.callCount(), 10, 'concurrent geometries keep their own sampled values');
});

test('an input failure stops the pressure search and a later attempt can recover', async t => {
  const { sample, point, client, remember } = fixture(t);
  const failure = new Error('Forecast file unavailable');
  const load = t.mock.method(client, 'load', async () => { throw failure; });
  await assert.rejects(sample([point], signal()), failure);
  assert.equal(load.mock.callCount(), 1, 'a fetch failure is not evidence to search other pressure levels');
  assert.equal(remember.mock.callCount(), 0);
  load.mock.restore();
  const recovered = await sample([point], signal());
  assert.equal(recovered.samples.length, 1); assert.ok(recovered.samples[0]);
});

test('a cancelled input cannot populate the cache for its replacement request', async t => {
  const { sample, point, client, load } = fixture(t);
  const read = client.load.bind(client);
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let first = true;
  t.mock.method(client, 'load', async (...args: Parameters<GridClient['load']>) => {
    const value = await read(...args);
    if (first) { first = false; enter(); await gate; }
    return value;
  });
  const controller = new AbortController(), pending = sample([point], controller.signal);
  await entered;
  const cancelled = assert.rejects(pending, { name: 'AbortError' });
  controller.abort();
  await cancelled;
  const replacement = sample([point], signal());
  release(); await cancelled;
  assert.ok((await replacement).samples[0]);
  assert.equal(load.mock.callCount(), 3, 'the aborted level must be loaded again, followed by its bracket');
});

test('cancelling one route consumer preserves a shared input for the other', async t => {
  const { sample, point, client, load } = fixture(t);
  const read = client.load.bind(client);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(client, 'load', async (...args: Parameters<GridClient['load']>) => {
    const value = await read(...args); await gate; args[2].throwIfAborted(); return value;
  });
  const controller = new AbortController();
  const first = sample([point], controller.signal), second = sample([point], signal());
  const cancelled = assert.rejects(first, { name: 'AbortError' });
  await new Promise<void>(resolve => setImmediate(resolve));
  controller.abort(); await cancelled; release();
  assert.ok((await second).samples[0]);
  assert.equal(load.mock.callCount(), 2);
});

test('cancelling during a catalog save rejects late results and lets a replacement retry persistence', async t => {
  const { sample, point, client } = fixture(t);
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const remember = t.mock.method(client, 'remember', async () => { enter(); await gate; return true; });
  const controller = new AbortController(), pending = sample([point], controller.signal);
  const cancelled = assert.rejects(pending, { name: 'AbortError' });
  await entered; controller.abort(); release(); await cancelled;
  assert.ok((await sample([point], signal())).samples[0]);
  assert.equal(remember.mock.callCount(), 2, 'an obsolete completion cannot mark the replacement catalog as saved');
});

test('cached route freshness includes offline state and clock rollback', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
  const { sample, point } = fixture(t);
  assert.equal((await sample([point], signal())).stale, false);
  t.mock.timers.setTime(WEATHER_NOW - 1);
  assert.equal((await sample([point], signal())).stale, true);
  t.mock.timers.setTime(WEATHER_NOW);
  const online = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  t.after(() => { if (online) Object.defineProperty(globalThis, 'navigator', online); else Reflect.deleteProperty(globalThis, 'navigator'); });
  assert.equal((await sample([point], signal())).stale, true);
});
