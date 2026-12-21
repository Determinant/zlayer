import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { calculateWindFlight, createRouteResolver, DEFAULT_ROUTE_PROFILE, routeDraftFromText, type FlightWindPoint } from '@zlayer/domain';
import { GridClient } from '../src/layers/weather-awc/grids/client';
import { routeWindIsStale } from '../src/layers/weather-awc/data';
import { createRouteWindClient } from '../src/layers/weather-awc/grids/route-wind-client';
import type { ForecastManifest, ForecastFrame } from '../src/layers/weather-awc/grids/native-source';
import { interpolateWind } from '../src/layers/weather-awc/grids/loading';
import { deferred } from './helpers/deferred';
import { gridFixture } from './fixtures/awc-grids';
import { WEATHER_NOW } from './fixtures/awc-advisories';

const signal = () => new AbortController().signal;
function fixture(t: TestContext) {
  const client = new GridClient('https://app.test/');
  const record = { manifest: gridFixture('winds').manifest, checkedAt: WEATHER_NOW, loading: false };
  t.mock.method(client, 'catalog', async () => record);
  t.mock.method(client, 'saved', () => true);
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

test('the last forecast hour gives a continuous partial headwind instead of a whole-cell cutoff', async t => {
  const { client, record, sample } = fixture(t);
  record.manifest.grid.bounds = [-1, -1, 2, 1];
  const until = Math.max(...record.manifest.frames.map(frame => frame.validTime));
  t.mock.method(client, 'load', async (manifest: ForecastManifest, frame: ForecastFrame) => {
    const count = manifest.grid.width * manifest.grid.height;
    const values = Float32Array.from({ length: count * 4 }, (_, i) =>
      [frame.pressureHpa === 700 ? 10000 : 4500, -30, 0, 0][Math.floor(i / count)]!);
    return { manifest, frame, values, byteLength: values.byteLength };
  });
  const plan = createRouteResolver([])({ ...routeDraftFromText('000000N0000000E 000000N0010000E'),
    profile: { ...DEFAULT_ROUTE_PROFILE, cruiseAltitudeFt: 6000, aircraft: {
      id: 'test', name: 'Test', cruiseTasKt: 120, cruiseFuelGph: 8,
      climb: { cruise: { tasKt: 80, rateFpm: 500 } }, descent: { tasKt: 100, rateFpm: 500 },
    } } });
  for (const covered of [1214, 1217, 1220]) {
    const flight = await calculateWindFlight(plan, until - covered * 1000, sample, signal());
    const leg = flight.legs[0]!, seconds = plan.distanceNm * 30 + covered / 4;
    assert.ok(Math.abs(leg.minutes! * 60 - seconds) < 1e-6);
    assert.ok(Math.abs(leg.windCoverage * seconds - covered) < 1e-6);
    assert.ok(Math.abs(leg.gallons! - seconds * 8 / 3600) < 1e-6);
  }
});

test('cold and warm route columns do not wait for a map interpolation', { timeout: 2000 }, async t => {
  const { sample, point, load, remember } = fixture(t);
  const first = await sample([point], signal());
  assert.equal(load.mock.callCount(), 2);
  const entered = deferred(), release = deferred();
  const map = interpolateWind(signal(), async () => { entered.resolve(); await release.promise; });
  await entered.promise;
  // The map stays blocked until both the warm and cold reads complete.
  try {
    const warm = await sample([{ ...point, altitudeFt: 7500 }], signal());
    assert.ok(Math.abs(warm.samples[0]!.eastKt - first.samples[0]!.eastKt - 20 * 1000 / 5500) < 1e-6);
    assert.equal(load.mock.callCount(), 2);
    assert.equal(remember.mock.callCount(), 1, 'solver iterations do not serialize the same offline catalog repeatedly');
    const cold = await sample([{ ...point, coordinate: [-110, 37] }], signal());
    assert.ok(cold.samples[0]);
    assert.equal(load.mock.callCount(), 4);
  } finally { release.resolve(); await map; }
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

for (const shared of [false, true]) test(shared
  ? 'cancelling one consumer preserves the shared input'
  : 'a cancelled input cannot populate the replacement cache', async t => {
  const { sample, point, client, load } = fixture(t);
  const entered = deferred(), release = deferred(), read = client.load.bind(client);
  t.mock.method(client, 'load', async (...args: Parameters<GridClient['load']>) => {
    const value = await read(...args);
    entered.resolve(); await release.promise;
    if (shared) args[2].throwIfAborted();
    return value;
  });
  const controller = new AbortController();
  const cancelled = assert.rejects(sample([point], controller.signal), { name: 'AbortError' });
  const second = shared ? sample([point], signal()) : undefined;
  await entered.promise;
  controller.abort(); await cancelled;
  const remaining = second ?? sample([point], signal());
  release.resolve();
  assert.ok((await remaining).samples[0]);
  assert.equal(load.mock.callCount(), shared ? 2 : 3, 'only a fully cancelled level needs reloading');
});

test('cancelling during a catalog save rejects late results and lets a replacement retry persistence', async t => {
  const { sample, point, client } = fixture(t);
  const entered = deferred(), release = deferred();
  const remember = t.mock.method(client, 'remember', async () => { entered.resolve(); await release.promise; return true; });
  const controller = new AbortController(), pending = sample([point], controller.signal);
  const cancelled = assert.rejects(pending, { name: 'AbortError' });
  await entered.promise; controller.abort(); release.resolve(); await cancelled;
  assert.ok((await sample([point], signal())).samples[0]);
  assert.equal(remember.mock.callCount(), 2, 'an obsolete completion cannot mark the replacement catalog as saved');
});

test('cached route freshness includes offline state and clock rollback', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
  const { sample, point } = fixture(t);
  const fresh = await sample([point], signal());
  assert.equal(fresh.stale, false);
  assert.equal(fresh.freshUntil, WEATHER_NOW + 600_000);
  assert.equal(routeWindIsStale(fresh, true, WEATHER_NOW + 600_000), false);
  assert.equal(routeWindIsStale(fresh, true, WEATHER_NOW + 600_001), true);
  assert.equal(routeWindIsStale(fresh, false), true);
  t.mock.timers.setTime(WEATHER_NOW - 1);
  assert.equal(routeWindIsStale(fresh, true), true);
  assert.equal((await sample([point], signal())).stale, true);
  t.mock.timers.setTime(WEATHER_NOW);
  const online = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  t.after(() => { if (online) Object.defineProperty(globalThis, 'navigator', online); else Reflect.deleteProperty(globalThis, 'navigator'); });
  assert.equal((await sample([point], signal())).stale, true);
});
