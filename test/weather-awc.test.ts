import { advisoryHazard } from '../src/layers/weather-awc/advisory-text';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { isAwcAdvisorySnapshot, isWeatherGeometry, type AwcAdvisoryProduct, type SurfaceSnapshot } from '@zlayer/contracts';
import { advisorySnapshot, advisorySource, WEATHER_NOW } from './fixtures/awc-advisories';
import cwaNullHazard from './fixtures/awc-cwa-null-hazard.json';
import { FORECAST_HOURS, isSourceCollection, normalizeAdvisories } from '../src/layers/weather-awc/source';
import { advisoryFrame, forecastStops, currentFrame, HOUR } from '../src/layers/weather-awc/time';
import { AdvisoryClient } from '../src/layers/weather-awc/client';
import { noaaAdvisoryUrl } from '../src/layers/weather-awc/advisory-endpoints';
import { pluginStorage as weatherStorage } from '../src/layers/weather-awc/storage';
import { GridClient } from '../src/layers/weather-awc/grids/client';
import { gridFixture } from './fixtures/awc-grids';
import { radarFixture } from './fixtures/radar';
import { pirepFixture } from './fixtures/pireps';
import { createWeatherController, forecastPreparation, forecastStreams, type WeatherState } from '../src/layers/weather-awc/controller';
import { createWeatherSelectors, forecastChanges, reconcileWeatherTime } from '../src/layers/weather-awc/selection';
import { mountWeatherClock, routeDepartureTime } from '../src/layers/weather-awc/clock';
import { weatherAwcPreferences } from '../src/layers/weather-awc/preferences';
import { createWeatherMap, ADVISORY_LAYERS } from '../src/layers/weather-awc/map';
import { WEATHER_LAYER_ANCHOR, ROUTE_LINE_ANCHOR, MapLayerHost } from '../src/core/map/layer';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { withAbort } from '../src/core/data/abort';
import { cacheFixture } from './helpers/cache';
import type { SurfaceState } from '../src/layers/weather-awc/progs/client';

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

test('disabling Progs releases decoded families, cancels restoration and restores again on re-enable', async t => {
  const env = environment(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  let released = 0, coverageReleased = 0, restores = 0;
  const signals: AbortSignal[] = [];
  const saved: SurfaceSnapshot = { schemaVersion: 2, product: 'analysis', checkedAt: WEATHER_NOW,
    source: 'https://test/catalog', sourceHash: 'a'.repeat(64), sourceCatalog: '{}', frames: [] };
  const controller = createWeatherController({ advisories: { restore: () => ({ loading: false }), refresh: async product => advisorySnapshot(product) },
    progs: { release() { released++; },
      async restore(product, signal) { restores++; signals.push(signal); return { loading: false, snapshot: { ...saved, product } }; },
      async refresh(product) { return { ...saved, product }; } },
    coverage: { release() { coverageReleased++; }, restore: () => ({ loading: false }),
      refresh: async () => { throw new Error('Offline'); }, load: async () => new ArrayBuffer(0) } });
  t.after(() => controller.detach());
  const input = { ...weatherAwcPreferences.select({ awcEnabled: true, awcProgs: true }), change() {} };
  controller.configure(input); controller.attach(); await flush();
  assert.ok(controller.getSnapshot().progs.analysis.snapshot);
  env.document.visibilityState = 'hidden'; env.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(released, 0, 'hidden pages retain enabled charts');
  controller.configure({ ...input, awcProgs: false });
  assert.equal(controller.getSnapshot().progs.analysis.snapshot, undefined);
  assert.equal(controller.getSnapshot().progs.forecast.snapshot, undefined);
  assert.ok(signals.every(signal => signal.aborted));
  assert.equal(released, 1); assert.equal(coverageReleased, 1);
  controller.configure({ ...input, awcProgs: false }); assert.equal(released, 1);
  const previous = restores;
  controller.configure(input); await flush();
  assert.equal(restores, previous + 2); assert.ok(controller.getSnapshot().progs.analysis.snapshot);
  controller.detach();
});
function environment(t: TestContext) {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const window = Object.assign(new EventTarget(), { localStorage: storage });
  const navigator = { onLine: true };
  const location = new URL('https://app.test/');
  for (const [key, value] of Object.entries({ window, document, navigator, location, localStorage: storage })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key); });
  }
  return { values, window, document, navigator };
}

test('selection caches reuse status-only updates and invalidate catalogs, filters, levels and expiry', t => {
  environment(t).navigator.onLine = false;
  t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
  const controller = createWeatherController({ advisories: { restore: product => ({ snapshot: advisorySnapshot(product), loading: false }),
    refresh: async () => { throw new Error('Not attached'); } } });
  controller.configure({ ...weatherAwcPreferences.select({ awcEnabled: true }), change() {} });
  const selectors = createWeatherSelectors();
  const initial: WeatherState = { ...controller.getSnapshot(), preferences: weatherAwcPreferences.select({ awcEnabled: true, awcGridMode: 'cloudCover' }) };
  const changes = selectors.forecastChanges(initial), times = selectors.forecastTimes(initial), advisories = selectors.visibleAdvisories(initial);
  const progress = { ...initial, grid: { ...initial.grid, loading: true, preparation: { ready: 1, total: 19, failed: 0 } },
    advisoryDisplay: { loading: true, ids: [] } };
  assert.equal(selectors.forecastChanges(progress), changes);
  assert.equal(selectors.forecastTimes(progress), times);
  assert.equal(selectors.visibleAdvisories(progress), advisories);
  assert.equal(selectors.forecastChanges({ ...progress, now: WEATHER_NOW + 1000 }), changes, 'non-radar forecast stops do not depend on clock ticks');
  const changed = [
    { ...initial, products: { ...initial.products, gairmet: { loading: false, snapshot: advisorySnapshot('gairmet', WEATHER_NOW + 3 * HOUR) } } },
    { ...initial, preferences: { ...initial.preferences, awcGairmet: false, awcFreezing: false } },
    { ...initial, grid: { ...initial.grid, products: { ...initial.grid.products, clouds: { loading: false, manifest: gridFixture('clouds').manifest } } } },
    { ...initial, preferences: { ...initial.preferences, awcGridMode: 'icingProbability' as const, awcGridAltitude: 12000 },
      grid: { ...initial.grid, products: { ...initial.grid.products, icing: { loading: false, manifest: gridFixture('icing').manifest } } } },
    { ...initial, preferences: { ...initial.preferences, awcWindBarbs: true },
      wind: { ...initial.wind, products: { ...initial.wind.products, winds: { loading: false, manifest: gridFixture('winds').manifest } } } },
  ];
  for (const state of changed) {
    assert.deepEqual(selectors.forecastChanges(state), forecastChanges(state));
    assert.deepEqual(selectors.forecastTimes(state), forecastChanges(state).map(change => change.time));
  }
  const radar = { ...initial, preferences: { ...initial.preferences, awcRadar: true },
    radar: { loading: false, snapshot: radarFixture(WEATHER_NOW, true).catalog } };
  const radarChanges = selectors.forecastChanges(radar);
  assert.ok(radarChanges.some(change => change.products.includes('radar')));
  assert.ok(!selectors.forecastChanges({ ...radar, now: WEATHER_NOW + 2 * HOUR }).some(change => change.products.includes('radar')),
    'history stops expire without a catalog replacement');
  assert.deepEqual(selectors.forecastChanges(radar), radarChanges, 'history availability follows clock rollback');
  const later = { ...initial, now: WEATHER_NOW + 20 * HOUR };
  assert.deepEqual(selectors.visibleAdvisories(later), [], 'cached bulletins expire at the requested time');
  assert.deepEqual(selectors.visibleAdvisories(initial), advisories, 'clock rollback re-evaluates applicability');
});

test('enabling winds preserves in-flight cloud saves and returning from temperature keeps their completed progress', async t => {
  const locks = navigator.locks;
  Object.assign(environment(t).navigator, { locks }); cacheFixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
  const fixture = gridFixture('clouds'), client = new GridClient('https://app.test/api/weather/grids/');
  let releaseBackground!: () => void, backgroundStarted!: () => void, windStarted!: () => void;
  const background = new Promise<void>(resolve => { releaseBackground = resolve; });
  const started = new Promise<void>(resolve => { backgroundStarted = resolve; });
  const windDiscovery = new Promise<void>(resolve => { windStarted = resolve; });
  const jobs: { time: number; signal: AbortSignal }[] = [], requested: string[] = [];
  t.mock.method(client, 'restore', async (product: string) => ({ loading: false, ...(product === 'clouds' ? { manifest: fixture.manifest } : {}) }));
  t.mock.method(client, 'refresh', async (product: string, signal: AbortSignal) => {
    if (product === 'clouds') return fixture.manifest;
    windStarted(); return withAbort(new Promise<never>(() => {}), signal);
  });
  const prepare = client.prepare.bind(client);
  t.mock.method(client, 'prepare', async (...args: Parameters<GridClient['prepare']>) => {
    jobs.push({ time: args[1].validTime, signal: args[2] });
    if (jobs.length === 2) backgroundStarted();
    await withAbort(background, args[2]);
    return prepare(...args);
  });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const frame = fixture.manifest.frames.find(frame => request.url.endsWith(frame.path));
    assert.ok(frame); requested.push(frame.path);
    return new Response(Uint8Array.from(Buffer.from(fixture.files[frame.path]!, 'base64')));
  });
  const controller = createWeatherController({ advisories: { restore: () => ({ loading: false }), refresh: async product => advisorySnapshot(product) },
    grids: client });
  t.after(() => controller.detach());
  let preferences = weatherAwcPreferences.select({ awcEnabled: true, awcGridMode: 'cloudCover',
    awcGairmet: false, awcSigmet: false, awcConvective: false, awcCwa: false });
  const change = (patch: Partial<typeof preferences>) => {
    preferences = { ...preferences, ...patch }; controller.configure({ ...preferences, change });
  };
  change({}); controller.attach();
  await started;
  assert.equal(controller.getSnapshot().grid.preparation?.ready, 1);
  controller.change({ awcWindBarbs: true }); await windDiscovery;
  assert.ok(jobs.every(job => !job.signal.aborted), 'wind demand must not cancel valid cloud work');
  assert.deepEqual(forecastPreparation(controller.getSnapshot()), { ready: 1, total: 3, failed: 0, limited: false });
  controller.setForecastInteraction('controls', true);
  assert.ok(jobs.every(job => !job.signal.aborted), 'a short interaction pauses new starts without discarding current downloads');
  const completed = new Promise<void>(resolve => {
    const unsubscribe = controller.subscribe(() => {
      if (controller.getSnapshot().grid.preparation?.ready === 3) { unsubscribe(); resolve(); }
    });
  });
  releaseBackground(); await completed;
  assert.equal(requested.length, 3, 'each cloud hour downloads once while the wind catalog is still pending');
  controller.change({ awcGridMode: 'temperature' });
  controller.change({ awcGridMode: 'cloudCover' });
  assert.equal(controller.getSnapshot().grid.preparation?.ready, 3, 'switching shading retains cloud completion receipts');
  controller.setForecastInteraction('controls', false); await flush();
  assert.equal(jobs.filter(job => job.time === WEATHER_NOW + 3 * HOUR).length, 1, 'the saved distant hour is not prepared a second time');
  controller.detach();
});

test('advisories retain full text, native altitude qualifiers, independent forecast times and multipart geometry', () => {
  const g = advisorySnapshot('gairmet');
  assert.equal(g.advisories[0]!.altitude, 'Base FZL · Top 25,000 ft · Freezing 8,000 ft–12,000 ft');
  assert.equal(g.advisories[1]!.altitude, '12,000 ft MSL');
  assert.deepEqual(g.frameTimes, FORECAST_HOURS.map(hour => WEATHER_NOW + hour * HOUR));
  const c = advisorySnapshot('cwa').advisories[0]!;
  assert.equal(c.text, 'SYNTHETIC CWA TEST');
  assert.equal(c.issuedAt, null, 'do not manufacture an issue timestamp from validity');
  const s = advisorySnapshot('sigmet');
  assert.equal(s.advisories[0]!.altitude, 'TOPS ABV FL450', 'numeric bounds must not turn open-ended tops into an exact upper limit');
  assert.equal(c.altitude, 'See bulletin for vertical extent');
  assert.notEqual(s.advisories[0]!.id, s.advisories[1]!.id);
  assert.ok(isWeatherGeometry({ type: 'MultiPolygon', coordinates: [advisorySource('cwa').features[0]!.geometry.coordinates] }));
  assert.ok(!isWeatherGeometry({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1]]] }));
  assert.ok(!isWeatherGeometry({ type: 'LineString', coordinates: [[NaN, 1], [0, 0]] }));
});

test('forecast refresh rejects truncation, mixed cycles, absent frames and malformed validity', () => {
  const inputs = FORECAST_HOURS.map(hour => advisorySource('gairmet', hour));
  assert.throws(() => normalizeAdvisories('gairmet', inputs.slice(0, 4), WEATHER_NOW, 'test'), /incomplete/);
  inputs[4] = advisorySource('gairmet', 12, WEATHER_NOW + 6 * HOUR);
  assert.throws(() => normalizeAdvisories('gairmet', inputs, WEATHER_NOW, 'test'), /changed during refresh/);
  inputs[0]!.features[0]!.properties.forecast = null;
  assert.throws(() => normalizeAdvisories('gairmet', inputs, WEATHER_NOW, 'test'), /invalid forecast times/);
  const c = advisorySource('cwa');
  assert.ok(!isSourceCollection({ ...c, exceededTransferLimit: true }));
  assert.ok(!isSourceCollection({ ...c, features: Array(400).fill(c.features[0]) }));
  c.features[0]!.properties.validTimeTo = 'not a time';
  assert.equal(normalizeAdvisories('cwa', [c], WEATHER_NOW, 'test').issues?.[0]?.reason, 'invalid-validity');
  const snapshot = advisorySnapshot('gairmet');
  snapshot.frameTimes[4]! += HOUR;
  assert.ok(!isAwcAdvisorySnapshot(snapshot));
});

test('CWA without a parsed hazard keeps its bulletin, geometry, validity and neighboring advisories', () => {
  assert.ok(isSourceCollection(cwaNullHazard));
  const checkedAt = Date.parse('2026-09-24T17:54:00Z');
  const snapshot = normalizeAdvisories('cwa', [cwaNullHazard], checkedAt, 'https://aviationweather.gov/api/data/cwa');
  assert.equal(snapshot.advisories.length, 2);
  const houston = snapshot.advisories.find(a => a.issuer === 'ZHU')!;
  const original = cwaNullHazard.features.find(f => f.properties.cwsu === 'ZHU')!;
  assert.equal(houston.identifier, '103');
  assert.equal(houston.hazard, 'UNK');
  assert.equal(advisoryHazard(houston), 'Unspecified hazard');
  assert.equal(houston.text, original.properties.cwaText);
  assert.equal(houston.altitude, 'TOPS TO FL400');
  assert.deepEqual(houston.geometry, original.geometry);
  assert.deepEqual(houston.sourceProperties, original.properties);
  assert.equal(houston.sourceProperties.hazard, null);
  assert.equal(houston.validFrom, Date.parse('2026-09-24T16:53:00Z'));
  assert.equal(houston.validTo, Date.parse('2026-09-24T17:56:00Z'));
  assert.equal(snapshot.advisories.find(a => a.issuer === 'ZKC')!.hazard, 'TS');
  assert.equal(advisoryFrame(snapshot, checkedAt).advisories.length, 2);
  assert.deepEqual(advisoryFrame(snapshot, houston.validTo!).advisories.map(a => a.issuer), ['ZKC']);
});

test('missing CWA hazards remain unspecified; malformed or unproven classifications remain source issues', () => {
  const cwa = advisorySource('cwa');
  delete cwa.features[0]!.properties.hazard;
  assert.equal(normalizeAdvisories('cwa', [cwa], WEATHER_NOW, 'test').advisories[0]!.hazard, 'UNK');
  for (const hazard of [0, true, {}, [], '', ' ']) {
    cwa.features[0]!.properties.hazard = hazard;
    assert.equal(normalizeAdvisories('cwa', [cwa], WEATHER_NOW, 'test').issues?.[0]?.reason, 'invalid-hazard');
  }
  cwa.features[0]!.properties.hazard = null;
  cwa.features[0]!.properties.validTimeTo = cwa.features[0]!.properties.validTimeFrom;
  assert.equal(normalizeAdvisories('cwa', [cwa], WEATHER_NOW, 'test').issues?.[0]?.reason, 'invalid-validity');
  for (const product of ['gairmet', 'sigmet'] as const) {
    const inputs = (product === 'gairmet' ? FORECAST_HOURS : [0]).map(hour => advisorySource(product, hour));
    inputs[0]!.features[0]!.properties.hazard = null;
    assert.equal(normalizeAdvisories(product, inputs, WEATHER_NOW, 'test').issues?.[0]?.reason, 'invalid-hazard');
  }
});

test('successful empty forecast frames are explicit; wholly empty packages do not invent forecast coverage', () => {
  const empty = { type: 'FeatureCollection' as const, features: [] };
  const inputs = FORECAST_HOURS.map(hour => hour === 0 ? advisorySource('gairmet', hour) : empty);
  const snapshot = normalizeAdvisories('gairmet', inputs, WEATHER_NOW, 'test');
  assert.deepEqual(advisoryFrame(snapshot, WEATHER_NOW + 6 * HOUR), { time: WEATHER_NOW + 6 * HOUR, advisories: [] });
  const noPackage = normalizeAdvisories('gairmet', Array(5).fill(empty), WEATHER_NOW, 'test');
  assert.deepEqual(advisoryFrame(noPackage, WEATHER_NOW), { time: undefined, advisories: [] });
});

test('snapshot selection advances at published times, respects the horizon and uses exclusive interval ends', () => {
  const g = advisorySnapshot('gairmet');
  assert.equal(advisoryFrame(g, WEATHER_NOW + 1.5 * HOUR).time, WEATHER_NOW);
  assert.equal(advisoryFrame(g, WEATHER_NOW + 3 * HOUR - 1).time, WEATHER_NOW, 'a future snapshot cannot appear before its timeline stop');
  assert.equal(advisoryFrame(g, WEATHER_NOW + 3 * HOUR).time, WEATHER_NOW + 3 * HOUR);
  assert.equal(advisoryFrame(g, WEATHER_NOW + 12 * HOUR + 1).time, undefined);
  assert.equal(advisoryFrame(g, WEATHER_NOW - 1).time, undefined);
  assert.equal(new Date(advisoryFrame(g, WEATHER_NOW + 6 * HOUR).time!).toISOString(), '2026-09-23T03:00:00.000Z');
  assert.equal(currentFrame([WEATHER_NOW, WEATHER_NOW + 6 * HOUR], WEATHER_NOW + 3 * HOUR, 3 * HOUR), undefined);
  const c = advisorySnapshot('cwa');
  assert.equal(advisoryFrame(c, WEATHER_NOW).advisories.length, 1);
  assert.equal(advisoryFrame(c, WEATHER_NOW + 2 * HOUR - 1).advisories.length, 1);
  assert.equal(advisoryFrame(c, WEATHER_NOW + 2 * HOUR).advisories.length, 0);
});

test('forecast stops use published times, skip gaps and retain a pinned frame after the clock passes it', () => {
  const times = [0, 3, 9, 12].map(hour => WEATHER_NOW + hour * HOUR);
  assert.deepEqual(forecastStops(times, WEATHER_NOW, null), [null, ...times.slice(1)]);
  assert.deepEqual(forecastStops(times, WEATHER_NOW + 4 * HOUR, times[1]!), [times[1], ...times.slice(2)], 'Next skips Now, which can resolve to the same pinned frame');
  assert.deepEqual(forecastStops(times, times[1]!, times[1]!), times.slice(1), 'a pinned stop survives the exact clock boundary');
  assert.deepEqual(forecastStops(times, WEATHER_NOW + 4 * HOUR, null), [null, ...times.slice(2)]);
  assert.deepEqual(forecastStops([], WEATHER_NOW, null), [null]);
  assert.deepEqual(forecastStops(times, WEATHER_NOW, WEATHER_NOW + HOUR), [null, ...times.slice(1)],
    'a selection retained from an inactive layer is not a change point');
  assert.deepEqual(forecastStops(times, WEATHER_NOW + 13 * HOUR, null), [null]);
});

test('Now keeps the preceding grid hour through its final minute without crossing gaps or the forecast horizon', () => {
  const times = [3, 0, 1].map(hour => WEATHER_NOW + hour * HOUR);
  assert.equal(currentFrame(times, WEATHER_NOW + HOUR - 1, HOUR), WEATHER_NOW);
  assert.equal(currentFrame(times, WEATHER_NOW + HOUR, HOUR), WEATHER_NOW + HOUR);
  assert.equal(currentFrame(times, WEATHER_NOW + 2 * HOUR, HOUR), undefined);
  assert.equal(currentFrame(times, WEATHER_NOW - 1, HOUR), undefined);
  assert.equal(currentFrame(times, WEATHER_NOW + 3 * HOUR + 1, HOUR), undefined);
  assert.equal(currentFrame([], WEATHER_NOW, HOUR), undefined);
});

test('enabled weather offers inspection without a toolbox and only selects after choosing its action', t => {
  environment(t);
  t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
  const controller = createWeatherController({ advisories: { restore: product => ({ snapshot: advisorySnapshot(product), loading: false }),
    refresh: async product => advisorySnapshot(product) } });
  t.after(() => controller.detach());
  const enabled = { ...weatherAwcPreferences.select({ awcEnabled: true }), change() {} };
  controller.configure(enabled);
  const point = { x: 100, y: 100 }, id = controller.visibleAdvisories()[0]!.id;
  controller.setPicker(() => [id]);
  const action = controller.contextActions(point)[0]!;
  assert.equal(action.label, 'Inspect weather');
  assert.deepEqual(controller.getSnapshot().selectedIds, [], 'opening the menu does not select anything');
  action.select();
  const previous = controller.getSnapshot();
  assert.deepEqual(previous.selectedIds, [id]);
  action.select();
  assert.notEqual(controller.getSnapshot().selectedIds, previous.selectedIds, 'choosing the same advisory reopens details');
  controller.clearSelection();
  assert.equal(controller.contextActions(point)[0]!.label, 'Inspect weather');
  action.select();
  assert.deepEqual(controller.getSnapshot().selectedIds, [id], 'closing details does not revoke an offered action');
  controller.configure({ ...enabled, awcEnabled: false });
  assert.deepEqual(controller.contextActions(point), []);
  action.select();
  assert.deepEqual(controller.getSnapshot().selectedIds, []);
  controller.configure(enabled);
  controller.setPicker(() => []);
  assert.deepEqual(controller.contextActions(point), [], 'no action outside available weather');
  controller.detach();
  assert.deepEqual(controller.contextActions(point), []);
});

test('NavLog departures accept future UTC minutes without inventing forecast stops and expire with overlays off', t => {
  t.after(() => controller.detach());
  const env = environment(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  const controller = createWeatherController({ advisories: { restore: () => ({ loading: false }),
    refresh: async product => advisorySnapshot(product) } });
  const input = { ...weatherAwcPreferences.select({ awcEnabled: false }), change() {} };
  const disconnect = controller.connectClock();
  controller.configure(input);
  const departure = WEATHER_NOW + 37 * 60_000;
  controller.selectDepartureTime(departure);
  assert.equal(controller.getSnapshot().selectedTime, departure);
  assert.deepEqual(controller.forecastTimes(), [], 'a departure is not a source forecast');
  for (const invalid of [WEATHER_NOW - 1, NaN, Infinity, 9e15]) {
    controller.selectDepartureTime(invalid);
    assert.equal(controller.getSnapshot().selectedTime, departure, 'invalid or past ETDs cannot change the selection');
  }
  controller.configure({ ...input, awcGridMode: 'temperature' });
  assert.equal(controller.getSnapshot().selectedTime, departure, 'missing catalogs and field changes retain the typed time');
  t.mock.timers.tick(37 * 60_000);
  assert.equal(controller.getSnapshot().selectedTime, null, 'elapsed ETDs resume Now even with overlays off');
  controller.attach();
  controller.selectDepartureTime(Date.now() + HOUR);
  controller.detach();
  env.document.visibilityState = 'hidden'; env.document.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(2 * HOUR);
  env.document.visibilityState = 'visible'; env.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(controller.getSnapshot().selectedTime, null, 'resume cannot leave an ETD in the past');
  controller.selectDepartureTime(Date.now() + 10 * 24 * HOUR);
  assert.equal(controller.getSnapshot().selectedTime, Date.now() + 10 * 24 * HOUR, 'times outside source coverage remain explicit');
  controller.selectDepartureTime(null);
  assert.equal(controller.getSnapshot().selectedTime, null);
  assert.equal(controller.getSnapshot().now, Date.now());
  disconnect();
});

test('a pinned weather frame stays on the map while its flight departure returns to Now with overlays off', t => {
  t.after(() => clock.stop());
  environment(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  const controller = createWeatherController({ advisories: { restore: () => ({ loading: false }),
    refresh: async product => advisorySnapshot(product) } });
  t.after(() => controller.detach());
  const frame = WEATHER_NOW + HOUR;
  let state: WeatherState = { ...controller.getSnapshot(), selectedTime: frame, selectedTimeSource: 'timeline' };
  const clock = mountWeatherClock(() => state, () => { state = reconcileWeatherTime(state, Date.now(), () => [frame]); });
  assert.equal(routeDepartureTime(state), frame);
  t.mock.timers.tick(HOUR);
  assert.equal(state.selectedTime, frame);
  assert.equal(routeDepartureTime(state), null);
  assert.equal(routeDepartureTime({ ...state, selectedTime: WEATHER_NOW - 60_000 }), null, 'radar history cannot set an ETD in the past');
});

test('rescheduling at the departure boundary expires the selection immediately with weather off', t => {
  t.after(() => clock.stop());
  environment(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  const controller = createWeatherController({ advisories: { restore: () => ({ loading: false }),
    refresh: async product => advisorySnapshot(product) } });
  let state: WeatherState = { ...controller.getSnapshot(), selectedTime: WEATHER_NOW + 1, selectedTimeSource: 'departure' };
  const clock = mountWeatherClock(() => state, () => { state = reconcileWeatherTime(state, Date.now()); });
  t.mock.timers.setTime(WEATHER_NOW + 1);
  clock.schedule(); t.mock.timers.tick(1);
  assert.equal(state.selectedTime, null);
});

test('time selection requires a published frame and survives refresh only while that frame remains available', async t => {
  t.after(() => controller.detach());
  environment(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  let base = WEATHER_NOW;
  const controller = createWeatherController({ advisories: { restore: product => ({ snapshot: advisorySnapshot(product), loading: false }),
    refresh: async product => advisorySnapshot(product, base) } });
  const input = { ...weatherAwcPreferences.select({ awcEnabled: true }), change() {} };
  controller.configure(input);
  controller.selectTime(WEATHER_NOW + HOUR);
  assert.equal(controller.getSnapshot().selectedTime, null, 'no invented intermediate forecast');
  controller.selectTime(WEATHER_NOW + 6 * HOUR);
  controller.attach(); t.mock.timers.tick(0); await flush();
  assert.equal(controller.getSnapshot().selectedTime, WEATHER_NOW + 6 * HOUR);
  base += 6 * HOUR;
  t.mock.timers.tick(6 * HOUR); await flush();
  assert.equal(controller.getSnapshot().selectedTime, WEATHER_NOW + 6 * HOUR, 'same timestamp in replacement package');
  base += 6 * HOUR;
  t.mock.timers.tick(6 * HOUR); await flush();
  assert.equal(controller.getSnapshot().selectedTime, null, 'removed frame returns to Now');
  controller.selectTime(base + 3 * HOUR);
  controller.configure({ ...input, awcGairmet: false, awcFreezing: true });
  assert.equal(controller.getSnapshot().selectedTime, base + 3 * HOUR, 'freezing contours share the forecast frames');
  controller.configure({ ...input, awcGairmet: false, awcFreezing: false });
  assert.deepEqual(controller.forecastTimes(), [base, base + 2 * HOUR]);
  assert.equal(controller.getSnapshot().selectedTime, null, 'only the remaining SIGMET/CWA validity boundaries contribute stops');
});

test('snapshot refresh only caches complete successes; failures and cancellations retain the last package', async t => {
  environment(t);
  const urls: URL[] = [];
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (input: string, options: RequestInit) => {
    assert.equal(options.cache, 'no-store');
    const url = new URL(input); urls.push(url);
    return fail ? new Response('outage', { status: 503 }) : Response.json(advisorySnapshot('gairmet'));
  });
  const client = new AdvisoryClient('https://app.test/api/weather/advisories/', true), signal = new AbortController().signal;
  const live = await client.refresh('gairmet', signal, WEATHER_NOW);
  assert.deepEqual(urls.map(u => u.href), ['https://app.test/info-server/api/weather/advisories/gairmet-v3.json']);
  assert.equal(JSON.parse(weatherStorage.slot('gairmet').read()!).endpoint, 'https://app.test/api/weather/advisories/');
  assert.deepEqual(client.restore('gairmet'), { snapshot: live, loading: false });
  assert.equal(new AdvisoryClient('https://other.test/').restore('gairmet').snapshot, undefined);
  fail = true;
  await assert.rejects(client.refresh('gairmet', signal, WEATHER_NOW + HOUR), /503/);
  assert.deepEqual(client.restore('gairmet').snapshot, live);
  const cancelled = new AbortController(); cancelled.abort(); fail = false;
  await assert.rejects(client.refresh('gairmet', cancelled.signal, WEATHER_NOW + HOUR), /abort/i);
  assert.deepEqual(client.restore('gairmet').snapshot, live);
});

test('published empty snapshots remove withdrawn advisories; future and wrong-product documents are rejected', async t => {
  environment(t);
  let body = advisorySnapshot('cwa');
  t.mock.method(globalThis, 'fetch', async () => Response.json(body));
  const client = new AdvisoryClient('https://feed.test/'), signal = new AbortController().signal;
  await client.refresh('cwa', signal, WEATHER_NOW);
  body = { ...body, advisories: [], checkedAt: WEATHER_NOW + 60_000 };
  await client.refresh('cwa', signal, WEATHER_NOW + 60_000);
  assert.deepEqual(client.restore('cwa').snapshot!.advisories, []);
  body = advisorySnapshot('sigmet');
  await assert.rejects(client.refresh('cwa', signal, WEATHER_NOW), /invalid product/);
  body = advisorySnapshot('cwa', WEATHER_NOW + HOUR);
  await assert.rejects(client.refresh('cwa', signal, WEATHER_NOW), /future source/);
});

test('advisories reject older empty publications across live, restored and concurrent clients and recover from clock rollback', async t => {
  const { values } = environment(t);
  const endpoint = 'https://feed.test/', signal = new AbortController().signal;
  const live = new AdvisoryClient(endpoint), restored = new AdvisoryClient(endpoint);
  let body = advisorySnapshot('sigmet');
  t.mock.method(globalThis, 'fetch', async () => Response.json(body));
  const first = await live.refresh('sigmet', signal, WEATHER_NOW);
  assert.deepEqual(restored.restore('sigmet').snapshot, first);
  t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW - 120_000 });
  assert.equal(new AdvisoryClient(endpoint).restore('sigmet').snapshot, undefined);
  t.mock.timers.setTime(WEATHER_NOW);
  body = { ...body, advisories: [], checkedAt: WEATHER_NOW - 120_000 };
  await assert.rejects(new AdvisoryClient(endpoint).refresh('sigmet', signal, WEATHER_NOW), /older source/);
  assert.deepEqual(live.restore('sigmet').snapshot, first);
  values.clear();
  for (const client of [live, restored]) await assert.rejects(client.refresh('sigmet', signal, WEATHER_NOW), /older source/);
  const corrected = await live.refresh('sigmet', signal, body.checkedAt);
  assert.deepEqual(corrected.advisories, []);
  assert.deepEqual(live.restore('sigmet').snapshot, corrected);
});

test('a stalled advisory cache lock cannot block live updates or write after its deadline', async t => {
  const { navigator, values } = environment(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release!: () => void, requestedKey: string | undefined;
  const wait = new Promise<void>(resolve => { release = resolve; });
  Object.assign(navigator, { locks: { async request(key: string, _options: unknown, save: () => boolean) {
    requestedKey = key;
    await wait;
    return save();
  } } });
  const snapshot = advisorySnapshot('sigmet');
  t.mock.method(globalThis, 'fetch', async () => Response.json(snapshot));
  const client = new AdvisoryClient('https://feed.test/');
  const result = client.refresh('sigmet', new AbortController().signal, WEATHER_NOW);
  await flush();
  assert.equal(requestedKey, weatherStorage.slot('sigmet').key);
  t.mock.timers.tick(10_000);
  assert.deepEqual(await result, snapshot);
  release(); await flush();
  assert.equal(values.size, 0, 'the late lock cannot write after the storage deadline');
});

test('gateway migration retains only matching AWC/NOAA snapshots without claiming a new source check', t => {
  environment(t);
  const baseUrl = 'https://app.test/api/weather/advisories/';
  const gateway = new AdvisoryClient(baseUrl, true), archive = new AdvisoryClient('https://other.test/');
  for (const product of ['gairmet', 'sigmet', 'cwa'] as const) {
    const endpoints = [baseUrl, 'https://app.test/weather/awc/snapshots/', 'https://app.test/weather/awc/', ...(product === 'gairmet' ? [] : [noaaAdvisoryUrl(product)])];
    for (const endpoint of endpoints) {
      const snapshot = { ...advisorySnapshot(product), ...(endpoint.includes('mapservices.weather.noaa.gov') ? { source: endpoint } : {}) };
      weatherStorage.slot(product).write(JSON.stringify({ endpoint, snapshot, fingerprint: 'a'.repeat(64) }));
      assert.deepEqual(gateway.restore(product), { snapshot, loading: false });
      assert.equal(archive.restore(product).snapshot, undefined, 'custom feeds cannot inherit gateway caches');
      if (endpoint !== baseUrl) assert.equal(new AdvisoryClient(baseUrl).restore(product).snapshot, undefined, 'migration is explicit');
    }
    const snapshot = advisorySnapshot(product);
    for (const endpoint of ['https://unrelated.test/', noaaAdvisoryUrl(product === 'sigmet' ? 'cwa' : 'sigmet')]) {
      weatherStorage.slot(product).write(JSON.stringify({ endpoint, snapshot }));
      assert.equal(gateway.restore(product).snapshot, undefined, 'unrelated source or another family cannot migrate');
    }
    weatherStorage.slot(product).write(JSON.stringify({ endpoint: baseUrl, snapshot: advisorySnapshot(product === 'cwa' ? 'sigmet' : 'cwa') }));
    assert.equal(gateway.restore(product).snapshot, undefined, 'a matching endpoint cannot override product validation');
  }
});

test('controller isolates failures, pins time across refreshes, expires offline at interval ends and stops demand', async t => {
  t.after(() => controller.detach());
  const env = environment(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  const calls: AwcAdvisoryProduct[] = [];
  const controller = createWeatherController({ advisories: { restore: () => ({ loading: false }), async refresh(product) {
    calls.push(product);
    if (product === 'sigmet') throw new Error('source outage');
    const snapshot = advisorySnapshot(product);
    if (product === 'cwa') snapshot.advisories[0]!.validTo = WEATHER_NOW + 6_000;
    return snapshot;
  } } });
  const input = { ...weatherAwcPreferences.select({ awcEnabled: true }), change() {} };
  controller.configure(input); controller.attach();
  t.mock.timers.tick(0); await flush();
  assert.equal(calls.length, 3);
  assert.equal(controller.getSnapshot().products.sigmet.error, 'source outage');
  assert.equal(controller.visibleAdvisories().filter(a => a.product === 'cwa').length, 1);
  env.navigator.onLine = false; env.window.dispatchEvent(new Event('offline'));
  t.mock.timers.tick(6_000); await flush();
  assert.equal(controller.visibleAdvisories().filter(a => a.product === 'cwa').length, 0);
  controller.selectTime(WEATHER_NOW + 6 * HOUR);
  assert.equal(controller.visibleAdvisories()[0]!.validFrom, WEATHER_NOW + 6 * HOUR);
  controller.configure({ ...input, awcIcing: false });
  assert.deepEqual(controller.visibleAdvisories(), []);
  t.mock.timers.tick(6 * 60_000); await flush();
  assert.equal(calls.length, 3, 'offline does not poll');
  controller.configure(input);
  env.navigator.onLine = true; env.window.dispatchEvent(new Event('online'));
  t.mock.timers.tick(0); await flush();
  assert.equal(controller.getSnapshot().selectedTime, WEATHER_NOW + 6 * HOUR);
  assert.equal(calls.length, 6);
  controller.configure({ ...input, awcEnabled: false });
  t.mock.timers.tick(6 * 60_000); await flush();
  assert.equal(calls.length, 6);
  assert.deepEqual(controller.visibleAdvisories(), []);
});

test('fresh grid data advances Now even while mobile clock timers are suspended', async t => {
  t.after(() => controller.detach());
  environment(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  const resumedAt = WEATHER_NOW + 8 * HOUR, fixture = gridFixture('clouds', 2, resumedAt);
  const grids = new GridClient('https://app.test/api/weather/grids/');
  let release!: () => void;
  const refreshed = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(grids, 'refresh', async () => { await refreshed; return fixture.manifest; });
  const requested: number[] = [];
  t.mock.method(grids, 'load', async (_manifest: unknown, frame: { validTime: number }) => {
    requested.push(frame.validTime); throw new Error('Raster loading ends this fixture');
  });
  t.mock.method(grids, 'prepare', async () => { throw new Error('Background loading ends this fixture'); });
  const controller = createWeatherController({ advisories: { restore: () => ({ loading: false }), refresh: async product => advisorySnapshot(product) },
    grids: grids });
  controller.configure({ ...weatherAwcPreferences.select({ awcEnabled: true, awcGridMode: 'cloudCover',
    awcGairmet: false, awcSigmet: false, awcConvective: false, awcCwa: false }), change() {} });
  controller.attach(); t.mock.timers.tick(0); await flush();
  // Move only Date, without delivering the periodic timer or a visibility event.
  t.mock.timers.setTime(resumedAt);
  assert.equal(controller.getSnapshot().now, WEATHER_NOW);
  release(); await flush();
  assert.equal(controller.getSnapshot().now, resumedAt);
  assert.equal(controller.getSnapshot().selectedTime, null);
  assert.equal(controller.getSnapshot().grid.products.clouds.manifest?.generation, fixture.manifest.generation);
  assert.deepEqual(requested, [resumedAt], 'the map requests the current hour from the refreshed catalog');
});

test('Now actions and page resume update the clock immediately while preserving a pinned forecast', t => {
  const env = environment(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  const controller = createWeatherController({ advisories: { restore: product => ({ snapshot: advisorySnapshot(product), loading: false }),
    refresh: async product => advisorySnapshot(product) } });
  t.after(() => controller.detach());
  controller.configure({ ...weatherAwcPreferences.select({ awcEnabled: true }), change() {} });
  controller.attach();
  t.mock.timers.setTime(WEATHER_NOW + HOUR);
  controller.selectTime(null);
  assert.equal(controller.getSnapshot().now, WEATHER_NOW + HOUR, 'Now works even when already selected');
  controller.selectTime(WEATHER_NOW + 9 * HOUR);
  for (const [index, name] of ['pageshow', 'focus'].entries()) {
    const resumedAt = WEATHER_NOW + (index + 2) * HOUR;
    t.mock.timers.setTime(resumedAt); env.window.dispatchEvent(new Event(name));
    assert.equal(controller.getSnapshot().now, resumedAt);
    assert.equal(controller.getSnapshot().selectedTime, WEATHER_NOW + 9 * HOUR);
  }
  t.mock.timers.setTime(WEATHER_NOW + 4 * HOUR); controller.selectTime(null);
  assert.equal(controller.getSnapshot().now, WEATHER_NOW + 4 * HOUR);
  assert.equal(controller.visibleAdvisories().find(a => a.product === 'gairmet')?.validFrom, WEATHER_NOW + 3 * HOUR);
  controller.detach();
  const stopped = controller.getSnapshot();
  t.mock.timers.setTime(WEATHER_NOW + 5 * HOUR);
  for (const name of ['pageshow', 'focus']) env.window.dispatchEvent(new Event(name));
  assert.equal(controller.getSnapshot(), stopped, 'detached controllers release resume listeners');
});

test('timeline steps follow displayed products and altitude while the shared selection survives changing fields', async t => {
  environment(t);
  const clouds = gridFixture('clouds').manifest, icing = gridFixture('icing').manifest;
  const selected = WEATHER_NOW + HOUR;
  icing.frames = icing.frames.filter(frame => frame.validTime !== selected || frame.altitudeFtMsl === 12000);
  const grids = new GridClient('https://app.test/');
  t.mock.method(grids, 'restore', async (product: 'clouds' | 'icing') => ({ manifest: product === 'clouds' ? clouds : icing, loading: false }));
  const controller = createWeatherController({ advisories: {
    restore: product => ({ snapshot: advisorySnapshot(product), loading: false }),
    refresh: async product => advisorySnapshot(product),
  },
    grids: grids });
  const input = { ...weatherAwcPreferences.select({ awcEnabled: true }), change() {} };
  controller.configure(input);
  assert.equal(controller.forecastTimes().includes(selected), false, 'an inactive grid must not add empty hourly steps to advisories');
  assert.ok(controller.forecastTimes().includes(WEATHER_NOW + 12 * HOUR));
  controller.configure({ ...input, awcGridMode: 'cloudCover' });
  await flush();
  assert.ok(controller.forecastTimes().includes(selected));
  controller.selectTime(selected);
  for (const awcGridMode of ['cloudCover', 'icingSeverity', 'freezingHighest', 'none'] as const) {
    controller.configure({ ...input, awcGridMode, awcGridAltitude: 8000 });
    await flush();
    assert.equal(controller.getSnapshot().selectedTime, selected);
    assert.equal(controller.forecastTimes().includes(selected), awcGridMode === 'cloudCover' || awcGridMode === 'freezingHighest');
  }
  controller.configure({ ...input, awcGridMode: 'icingSeverity', awcGridAltitude: 12000 });
  assert.ok(controller.forecastTimes().includes(selected), 'only the altitude with this forecast contributes its step');
  controller.selectTime(selected + 15 * 60_000);
  assert.equal(controller.getSnapshot().selectedTime, selected, 'no synthetic intermediate stop is added');
});

test('timeline unions actual advisory validity boundaries and grid frames for enabled products only', async t => {
  environment(t);
  const snapshots = { gairmet: advisorySnapshot('gairmet'), sigmet: advisorySnapshot('sigmet'), cwa: advisorySnapshot('cwa') };
  const convective = snapshots.sigmet.advisories.find(a => a.hazard === 'CONVECTIVE')!;
  convective.validFrom = WEATHER_NOW + 17 * 60_000;
  convective.validTo = WEATHER_NOW + 102 * 60_000;
  const cwa = snapshots.cwa.advisories[0]!;
  cwa.validFrom = WEATHER_NOW + 31 * 60_000;
  cwa.validTo = WEATHER_NOW + 56 * 60_000;
  const clouds = gridFixture('clouds').manifest;
  const grids = new GridClient('https://app.test/');
  t.mock.method(grids, 'restore', async (product: string) => ({ loading: false, ...(product === 'clouds' ? { manifest: clouds } : {}) }));
  const controller = createWeatherController({ advisories: { restore: product => ({ snapshot: snapshots[product], loading: false }),
    refresh: async product => snapshots[product] },
    grids: grids });
  const input = { ...weatherAwcPreferences.select({ awcEnabled: true, awcGridMode: 'cloudCover' }), change() {} };
  controller.configure(input);
  await flush();
  assert.deepEqual(controller.forecastTimes(), [...new Set([
    ...snapshots.gairmet.frameTimes, ...clouds.frames.map(frame => frame.validTime),
    ...[17, 102, 31, 56, 120].map(minute => WEATHER_NOW + minute * 60_000),
  ])].sort((a, b) => a - b));
  assert.deepEqual(controller.forecastChanges().find(change => change.time === convective.validFrom)?.products, ['sigmet']);
  assert.deepEqual(controller.forecastChanges().find(change => change.time === WEATHER_NOW + 3 * HOUR)?.products, ['gairmet', 'clouds']);
  controller.selectTime(convective.validFrom);
  assert.ok(controller.visibleAdvisories().some(a => a.id === convective.id));
  assert.equal(controller.visibleAdvisories().find(a => a.product === 'gairmet')?.validFrom, WEATHER_NOW);
  controller.selectTime(convective.validTo);
  assert.ok(!controller.visibleAdvisories().some(a => a.id === convective.id));
  controller.configure({ ...input, awcConvective: false, awcCwa: false, awcSigmet: false });
  assert.deepEqual(controller.forecastTimes(), [...new Set([
    ...snapshots.gairmet.frameTimes, ...clouds.frames.map(frame => frame.validTime),
  ])].sort((a, b) => a - b));
});

test('surface file restoration survives failed refreshes, cannot replace live data, and stops on detach', async t => {
  environment(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  const saved: SurfaceSnapshot = { schemaVersion: 2, product: 'analysis', checkedAt: WEATHER_NOW,
    source: 'https://test/catalog', sourceHash: 'a'.repeat(64), sourceCatalog: '{}', frames: [] };
  const live = { ...saved, sourceHash: 'b'.repeat(64) };
  let restore!: (state: SurfaceState) => void, restoreSignal!: AbortSignal;
  let finish!: (value: SurfaceSnapshot) => void, fail!: (reason: Error) => void;
  const controller = createWeatherController({ advisories: { restore: () => ({ loading: false }), refresh: async product => advisorySnapshot(product) },
    progs: {
    restore: async (product, signal) => {
      if (product === 'forecast') return { loading: false };
      restoreSignal = signal;
      return new Promise<SurfaceState>(resolve => { restore = resolve; });
    }, refresh: async product => product === 'forecast' ? { ...live, product } : new Promise<SurfaceSnapshot>((resolve, reject) => { finish = resolve; fail = reject; }),
  } });
  t.after(() => controller.detach());
  controller.configure({ ...weatherAwcPreferences.select({ awcEnabled: true, awcProgs: true }), change() {} });
  controller.attach(); t.mock.timers.tick(0); await flush();
  restore({ snapshot: saved, loading: false }); await flush();
  fail(new Error('Offline')); await flush();
  assert.equal(controller.getSnapshot().progs.analysis.snapshot, saved, 'refresh failure retains a snapshot restored while the request was pending');
  assert.equal(controller.getSnapshot().progs.analysis.error, 'Offline');
  controller.attach(); t.mock.timers.tick(0); await flush();
  finish(live); await flush(); restore({ snapshot: saved, loading: false }); await flush();
  assert.equal(controller.getSnapshot().progs.analysis.snapshot, live, 'late restoration cannot overwrite newer live charts');
  controller.attach(); t.mock.timers.tick(0); await flush();
  controller.detach();
  assert.equal(restoreSignal.aborted, true);
  restore({ snapshot: saved, loading: false }); finish(saved); await flush();
  assert.equal(controller.getSnapshot().progs.analysis.snapshot, live, 'detached work cannot publish');
});

test('late work cannot publish after detach/remount and all loading flags clear on cancellation', async t => {
  environment(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  let complete: (() => void) | undefined;
  let oldSignal: AbortSignal | undefined;
  const controller = createWeatherController({ advisories: { restore: () => ({ loading: false }),
    async refresh(product, signal) {
      oldSignal = signal;
      await new Promise<void>(resolve => { complete = resolve; });
      return advisorySnapshot(product);
    },
  } });
  controller.configure({ ...weatherAwcPreferences.select({ awcEnabled: true }), change() {} });
  controller.attach(); t.mock.timers.tick(0); await flush();
  controller.detach();
  assert.equal(oldSignal!.aborted, true);
  assert.ok(Object.values(controller.getSnapshot().products).every(p => !p.loading));
  controller.attach(); complete!(); await flush();
  assert.ok(Object.values(controller.getSnapshot().products).every(p => !p.snapshot));
  controller.detach();
});

for (const advisory of ['gairmet', 'sigmet', 'cwa'] as const) test(`all weather acquisition streams clear loading on detach and offline reattach (${advisory})`, async t => {
  const env = environment(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  const signals: AbortSignal[] = [];
  const pending = async (signal: AbortSignal): Promise<never> => {
    signals.push(signal);
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  };
  const catalog = { restore: () => ({ loading: false }), refresh: pending, load: async (): Promise<never> => { throw new Error('No image requested'); } };
  const grids = new GridClient('https://app.test/');
  t.mock.method(grids, 'restore', async () => ({ loading: false }));
  t.mock.method(grids, 'refresh', (_product: unknown, signal: AbortSignal) => pending(signal));
  const controller = createWeatherController({
    advisories: { restore: () => ({ loading: false }), refresh: async (product, signal) =>
      product === advisory ? pending(signal) : advisorySnapshot(product) },
    progs: { restore: async () => ({ loading: false }), refresh: (_product, signal) => pending(signal) },
    grids, radar: catalog, motion: catalog, coverage: catalog,
  });
  t.after(controller.detach);
  const mode = advisory === 'sigmet' ? 'icingProbability' : 'cloudCover';
  controller.configure({ ...weatherAwcPreferences.select({ awcEnabled: true, awcRadar: true, awcRadarMotion: true, awcProgs: true,
    awcGridMode: mode, awcWindBarbs: true, awcCwa: true }), change() {} });
  controller.attach(); t.mock.timers.tick(0); await flush();
  const loading = () => {
    const s = controller.getSnapshot();
    return [s.products[advisory].loading, s.progs.analysis.loading, s.progs.forecast.loading,
      s.radar.loading, s.radarMotion.loading, s.coverage.loading,
      s.grid.products[mode === 'cloudCover' ? 'clouds' : 'icing'].loading, s.wind.products.winds.loading];
  };
  assert.deepEqual(loading(), Array(8).fill(true));
  controller.detach(); await flush();
  assert.deepEqual(loading(), Array(8).fill(false));
  assert.equal(signals.length, 8); assert.ok(signals.every(signal => signal.aborted));
  env.navigator.onLine = false;
  controller.attach(); t.mock.timers.tick(0); await flush();
  assert.deepEqual(loading(), Array(8).fill(false));
  assert.equal(signals.length, 8);
  controller.detach();
});

test('renderer status does not move the weather clock, and Progs retries do not retry numeric fields', t => {
  environment(t);
  t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
  const controller = createWeatherController({ advisories: {
    restore: product => ({ snapshot: advisorySnapshot(product), loading: false }), refresh: async product => advisorySnapshot(product),
  } });
  controller.configure({ ...weatherAwcPreferences.select({ awcEnabled: true }), change() {} });
  const time = controller.forecastTimes().find(time => time > WEATHER_NOW)!;
  controller.selectTime(time);
  t.mock.timers.setTime(WEATHER_NOW + 24 * HOUR);
  controller.setRadarDisplay({ loading: false, sites: [] });
  controller.setGridRenderError('Renderer failed');
  assert.equal(controller.getSnapshot().now, WEATHER_NOW);
  assert.equal(controller.getSnapshot().selectedTime, time);
  controller.retryProgs();
  assert.equal(controller.getSnapshot().progsRetry, 1);
  assert.equal(controller.getSnapshot().forecastRetry, 0);
  controller.retryForecasts();
  assert.equal(controller.getSnapshot().progsRetry, 1);
  assert.equal(controller.getSnapshot().forecastRetry, 1);
  controller.detach();
});

test('PIREP reopening checks overdue data, preserves request cadence and retries failed drawing', async t => {
  t.after(() => controller.detach());
  const env = environment(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  const snapshot = pirepFixture(), signals: AbortSignal[] = [];
  let failure = false, pending: Promise<void> | undefined;
  const controller = createWeatherController({
    advisories: { restore: () => ({ loading: false }), refresh: async product => advisorySnapshot(product) },
    pireps: { restore: async () => ({ snapshot, loading: false, restored: true }), async refresh(signal, onReady) {
      signals.push(signal);
      if (failure) throw new Error('PIREP source unavailable');
      onReady?.(snapshot);
      if (pending) await withAbort(pending, signal);
      return snapshot;
    } },
  });
  const input = { ...weatherAwcPreferences.select({ awcEnabled: true, awcPireps: true }), change() {} };
  controller.configure(input); controller.attach(); t.mock.timers.tick(0); await flush();
  assert.equal(signals.length, 1);
  controller.closePireps();
  controller.checkPireps(); controller.checkPireps(); t.mock.timers.tick(0); await flush();
  assert.equal(signals.length, 1, 'fresh data does not refetch on repeated reopening');
  assert.equal(controller.getSnapshot().pirepRetry, 0, 'healthy drawing needs no retry');
  controller.setPirepDisplay({ loading: false, error: 'Drawing failed' });
  controller.checkPireps(); t.mock.timers.tick(0); await flush();
  assert.equal(controller.getSnapshot().pirepRetry, 1);
  assert.equal(signals.length, 1, 'drawing recovery does not force acquisition');
  controller.setPirepDisplay({ loading: false });
  t.mock.timers.tick(59_999); await flush(); assert.equal(signals.length, 1);
  failure = true; t.mock.timers.tick(1); await flush();
  assert.equal(signals.length, 2); assert.equal(controller.getSnapshot().pireps.snapshot, snapshot);
  controller.checkPireps(); t.mock.timers.tick(0); await flush();
  assert.equal(signals.length, 2, 'reopening does not bypass failure backoff');
  failure = false; t.mock.timers.tick(30_000); await flush();
  assert.equal(signals.length, 3); assert.equal(controller.getSnapshot().pireps.error, undefined);
  assert.equal(controller.getSnapshot().pirepSelection, null, 'automatic updates leave closed reports closed');

  // Advancing Date without timers simulates a delayed callback when reopening.
  t.mock.timers.setTime(Date.now() + 61_000);
  let finish!: () => void;
  pending = new Promise(resolve => { finish = resolve; });
  controller.checkPireps(); t.mock.timers.tick(0); await flush(); assert.equal(signals.length, 4);
  assert.equal(controller.getSnapshot().pireps.loading, true, 'optional persistence still owns the active refresh');
  controller.checkPireps(); t.mock.timers.tick(0); await flush();
  assert.equal(signals.length, 4); assert.equal(signals.at(-1)!.aborted, false);
  finish(); await flush(); pending = undefined;
  controller.checkPireps(); t.mock.timers.tick(0); await flush();
  assert.equal(signals.length, 4, 'local completion throttles checks even when the source timestamp is old');

  env.navigator.onLine = false; env.window.dispatchEvent(new Event('offline'));
  t.mock.timers.tick(61_000); controller.checkPireps(); t.mock.timers.tick(0); await flush();
  assert.equal(signals.length, 4, 'offline checks cannot request');
  env.navigator.onLine = true; env.window.dispatchEvent(new Event('online'));
  t.mock.timers.tick(0); await flush(); assert.equal(signals.length, 5);
  env.document.visibilityState = 'hidden'; env.document.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(61_000); controller.checkPireps(); t.mock.timers.tick(0); await flush();
  assert.equal(signals.length, 5, 'hidden pages do not poll');
  env.document.visibilityState = 'visible'; env.document.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(0); await flush(); assert.equal(signals.length, 6);
  controller.configure({ ...input, awcPireps: false }); controller.checkPireps();
  t.mock.timers.tick(61_000); await flush(); assert.equal(signals.length, 6);
});

test('delayed PIREP restoration is cancelled on disable and detach without publishing obsolete data', async t => {
  t.after(() => controller.detach());
  const env = environment(t); env.navigator.onLine = false;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  const saved = { snapshot: pirepFixture(), loading: false, restored: true };
  const restores: { signal: AbortSignal; finish: (value: typeof saved) => void }[] = [];
  const controller = createWeatherController({
    advisories: { restore: () => ({ loading: false }), refresh: async product => advisorySnapshot(product) },
    pireps: { restore: signal => new Promise(resolve => { restores.push({ signal, finish: resolve }); }),
      refresh: async () => { throw new Error('Offline restoration must not fetch'); } },
  });
  const input = { ...weatherAwcPreferences.select({ awcEnabled: true, awcPireps: true }), change() {} };
  controller.configure(input); controller.attach();
  const disabled = restores.at(-1)!;
  controller.configure({ ...input, awcPireps: false });
  assert.equal(disabled.signal.aborted, true);
  for (const restore of restores) restore.finish(saved);
  await flush();
  assert.equal(controller.getSnapshot().pireps.snapshot, undefined);
  controller.configure(input);
  const detached = restores.at(-1)!;
  controller.detach(); assert.equal(detached.signal.aborted, true);
  detached.finish(saved); await flush();
  assert.equal(controller.getSnapshot().pireps.snapshot, undefined);
  controller.attach(); restores.at(-1)!.finish(saved); await flush();
  assert.equal(controller.getSnapshot().pireps.snapshot, saved.snapshot, 'reattachment can restore normally');
});

test('PIREP interactions release only their own highlight and clear with panel and layer lifetime', t => {
  environment(t);
  const controller = createWeatherController({ advisories: {
    restore: () => ({ loading: false }), refresh: async () => { throw new Error('Unexpected fetch'); },
  } });
  const preferences = weatherAwcPreferences.select({ awcEnabled: true, awcPireps: true });
  controller.configure({ ...preferences, change() {} });
  const focused = controller.highlightPirep('focused'), hovered = controller.highlightPirep('hovered');
  assert.equal(controller.getSnapshot().pirepHighlight, 'hovered');
  hovered(); assert.equal(controller.getSnapshot().pirepHighlight, 'focused');
  const newer = controller.highlightPirep('newer');
  focused(); assert.equal(controller.getSnapshot().pirepHighlight, 'newer');
  controller.closePireps(); assert.equal(controller.getSnapshot().pirepHighlight, undefined);
  const reopened = controller.highlightPirep('reopened');
  newer(); assert.equal(controller.getSnapshot().pirepHighlight, 'reopened', 'old cleanup cannot clear a newer reader');
  controller.configure({ ...preferences, awcPireps: false, change() {} });
  assert.equal(controller.getSnapshot().pirepHighlight, undefined); reopened();
  controller.highlightPirep('detaching'); controller.detach();
  assert.equal(controller.getSnapshot().pirepHighlight, undefined);
});

test('advisory reattachment keeps shading below route/navigation layers and releases map resources', t => {
  t.after(() => host.unmount());
  const env = environment(t); env.navigator.onLine = false;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  const controller = createWeatherController({ advisories: { restore: product => ({ snapshot: advisorySnapshot(product), loading: false }),
    refresh: async () => { throw new Error('Offline must not request'); } } });
  controller.configure({ ...weatherAwcPreferences.select({ awcEnabled: true }), change() {} });
  const sources = new Map<string, unknown>();
  const order = [WEATHER_LAYER_ANCHOR, 'route-line', ROUTE_LINE_ANCHOR, 'navigation'];
  let writes = 0;
  const map = { addSource(id: string, source: unknown) { sources.set(id, source); },
    getSource(id: string) { return sources.has(id) ? { setData() { writes++; } } : undefined; },
    removeSource(id: string) { sources.delete(id); },
    addLayer(layer: { id: string }, before?: string) {
      if (before) assert.ok(order.includes(before)); order.splice(before ? order.indexOf(before) : order.length, 0, layer.id);
    },
    moveLayer(id: string, before?: string) { order.splice(order.indexOf(id), 1); order.splice(before ? order.indexOf(before) : order.length, 0, id); },
    getLayer(id: string) { return order.includes(id); }, removeLayer(id: string) { order.splice(order.indexOf(id), 1); },
    queryRenderedFeatures() { return []; }, setPaintProperty() {}, setLayoutProperty() {}, hasImage() { return false; }, on() {}, off() {},
  } as unknown as MapLibreMap;
  const host = new MapLayerHost(map, (_id, error) => { throw error; });
  const layer = createWeatherMap(controller);
  for (let i = 0; i < 3; i++) {
    host.reconcile([layer]);
    assert.deepEqual(order, [...ADVISORY_LAYERS, 'weather-awc-pirep-circles', WEATHER_LAYER_ANCHOR,
      'route-line', ROUTE_LINE_ANCHOR, 'navigation', 'weather-awc-pirep-highlight-halo',
      'weather-awc-pirep-highlight', 'zlayer-focused-weather-awc']);
    assert.ok(writes > i, 'saved data renders immediately on attachment');
    host.reconcile([]);
    assert.equal(sources.size, 0);
    assert.deepEqual(order, [WEATHER_LAYER_ANCHOR, 'route-line', ROUTE_LINE_ANCHOR, 'navigation']);
  }
});

test('advisory source failures clear shown counts and recover unchanged IDs without changing layer order', async t => {
  const env = environment(t); env.navigator.onLine = false;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  const controller = createWeatherController({ advisories: { restore: product => ({ snapshot: advisorySnapshot(product), loading: false }),
    refresh: async () => { throw new Error('Offline must not request'); } } });
  controller.configure({ ...weatherAwcPreferences.select({ awcEnabled: true }), change() {} });
  type Layer = { id: string; layout?: Record<string, unknown> };
  const layers: Layer[] = [{ id: WEATHER_LAYER_ANCHOR }, { id: 'navigation' }];
  const sources = new Set<string>(), handlers = new Set<(event: { sourceId: string; error: Error }) => void>();
  const writes: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const map = {
    addSource(id: string) { sources.add(id); }, removeSource(id: string) { sources.delete(id); },
    getSource(id: string) { return sources.has(id) ? { setData: () => new Promise<void>((resolve, reject) => { writes.push({ resolve, reject }); }) } : undefined; },
    getStyle: () => ({ layers }), getLayer: (id: string) => layers.find(layer => layer.id === id),
    addLayer(layer: Layer, before?: string) { layers.splice(before ? layers.findIndex(item => item.id === before) : layers.length, 0, layer); },
    removeLayer(id: string) { layers.splice(layers.findIndex(layer => layer.id === id), 1); },
    moveLayer(id: string, before?: string) {
      const [layer] = layers.splice(layers.findIndex(layer => layer.id === id), 1);
      layers.splice(before ? layers.findIndex(layer => layer.id === before) : layers.length, 0, layer!);
    },
    setLayoutProperty(id: string, property: string, value: unknown) { (layers.find(layer => layer.id === id)!.layout ??= {})[property] = value; },
    setPaintProperty() {}, queryRenderedFeatures: () => [], hasImage: () => false,
    on(name: string, listener: (event: { sourceId: string; error: Error }) => void) { if (name === 'error') handlers.add(listener); },
    off(name: string, listener: (event: { sourceId: string; error: Error }) => void) { if (name === 'error') handlers.delete(listener); },
  };
  const host = new MapLayerHost(map as unknown as MapLibreMap, (_id, error) => { throw error; }); t.after(() => host.unmount());
  const layer = createWeatherMap(controller); host.reconcile([layer]);
  assert.equal(writes.length, 1); assert.equal(controller.getSnapshot().advisoryDisplay.loading, true);
  assert.deepEqual(controller.getSnapshot().advisoryDisplay.ids, [], 'submission does not count as rendered');
  map.addLayer({ id: 'retained-wind' }, ADVISORY_LAYERS[1]);
  map.addLayer({ id: 'retained-radar' }, WEATHER_LAYER_ANCHOR);
  map.addLayer({ id: 'retained-progs' }, WEATHER_LAYER_ANCHOR);
  const order = layers.map(layer => layer.id);
  const fail = () => { for (const listener of handlers) listener({ sourceId: 'weather-awc-advisories', error: new Error('Worker failed') }); };
  fail(); writes[0]!.resolve(); await flush();
  assert.match(controller.getSnapshot().advisoryDisplay.error!, /Worker failed/);
  assert.deepEqual(controller.getSnapshot().advisoryDisplay.ids, []);
  assert.ok(ADVISORY_LAYERS.every(id => map.getLayer(id)!.layout!.visibility === 'none'));
  layer.update(); assert.equal(writes.length, 1, 'ordinary updates cannot loop failed worker submissions');
  controller.retryAdvisories(); assert.equal(writes.length, 2);
  assert.deepEqual(layers.map(layer => layer.id), order, 'recovery retains wind, radar, Progs and navigation insertion points');
  writes[1]!.resolve(); await flush();
  assert.equal(controller.getSnapshot().advisoryDisplay.error, undefined);
  assert.deepEqual(controller.getSnapshot().advisoryDisplay.ids, controller.visibleAdvisories().map(advisory => advisory.id));
  const selections = t.mock.method(controller, 'visibleAdvisories');
  controller.setCoverageDisplay({ loading: true });
  controller.setRadarMotionDisplay({ loading: false, cells: 1, stations: 1 });
  assert.equal(selections.mock.callCount(), 0, 'other render receipts do not reselect advisories');
  assert.equal(writes.length, 2);
  fail(); controller.retryAdvisories(); writes[2]!.reject(new Error('Source rejected')); await flush();
  assert.match(controller.getSnapshot().advisoryDisplay.error!, /Source rejected/);
  controller.retryAdvisories();
  const detached = t.mock.method(controller, 'detach');
  const cleanupErrors = t.mock.method(console, 'error', () => {});
  t.mock.method(controller, 'setCoverageDisplay', () => { throw new Error('Coverage cleanup failed'); });
  host.unmount(); writes[3]!.resolve(); await flush();
  assert.equal(detached.mock.callCount(), 1, 'one child cleanup exception cannot retain the controller');
  assert.equal(cleanupErrors.mock.callCount(), 1);
  assert.deepEqual(controller.getSnapshot().advisoryDisplay, { loading: false, ids: [] });
  assert.equal(handlers.size, 0); assert.equal(sources.size, 0);
});

test('G-AIRMET severity is preserved and displayed without reinterpreting SIGMET numeric codes', () => {
  const inputs = FORECAST_HOURS.map(hour => advisorySource('gairmet', hour));
  for (const input of inputs) input.features[0]!.properties.severity = 'MOD';
  const snapshot = normalizeAdvisories('gairmet', inputs, WEATHER_NOW, 'test');
  const advisory = snapshot.advisories[0]!;
  assert.equal(advisory.severity, 'MOD');
  assert.equal(advisoryHazard(advisory), 'Moderate · Icing');
  const legacy = { ...advisory }; delete legacy.severity;
  assert.equal(advisoryHazard(legacy), 'Moderate · Icing');
  assert.ok(isAwcAdvisorySnapshot({ ...snapshot, advisories: [legacy] }));
  const sigmet = advisorySnapshot('sigmet').advisories[0]!;
  sigmet.sourceProperties.severity = 5;
  assert.ok(!advisoryHazard(sigmet).includes('Severe'));
});

test('weather clock sleeps when switched off or hidden and resumes current time immediately', async t => {
  t.after(() => controller.detach());
  const env = environment(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: WEATHER_NOW });
  const controller = createWeatherController({ advisories: { restore: () => ({ loading: false }),
    refresh: async product => advisorySnapshot(product) } });
  const input = { ...weatherAwcPreferences.select({ awcEnabled: false, awcGairmet: false,
    awcSigmet: false, awcConvective: false, awcCwa: false }), change() {} };
  controller.configure(input); controller.attach();
  let publications = 0;
  controller.subscribe(() => publications++);
  t.mock.timers.tick(60000); await flush();
  assert.equal(publications, 0, 'weather off schedules no recurring work');
  controller.configure({ ...input, awcEnabled: true });
  await flush(); publications = 0;
  t.mock.timers.tick(60000); await flush();
  assert.equal(publications, 0, 'the master switch alone needs no recurring clock');
  input.awcCwa = true;
  controller.configure({ ...input, awcEnabled: true });
  await flush();
  const enabledTime = controller.getSnapshot().now;
  for (let i = 0; i < 15; i++) {
    t.mock.timers.tick(1000); controller.configure({ ...input, awcEnabled: true });
  }
  await flush();
  assert.ok(controller.getSnapshot().now > enabledTime, 'unchanged configuration cannot postpone the resumed clock');
  env.document.visibilityState = 'hidden'; env.document.dispatchEvent(new Event('visibilitychange'));
  await flush(); publications = 0;
  t.mock.timers.tick(60000); await flush();
  assert.equal(publications, 0, 'hidden weather schedules no recurring clock work');
  env.document.visibilityState = 'visible'; env.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(controller.getSnapshot().now, Date.now());
  const resumed = publications;
  t.mock.timers.tick(15000); await flush(); assert.ok(publications > resumed);
});


test('disabled weather does not restore catalogs; activation restores cached data once and honors reduced downloads', t => {
  environment(t).navigator.onLine = false;
  t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
  const restored: string[] = [];
  const grids = new GridClient('https://example.test/grids/');
  t.mock.method(grids, 'restore', async (product: string) => { restored.push(product); return { loading: false }; });
  const controller = createWeatherController({ grids, advisories: {
    restore: product => { restored.push(product); return { snapshot: advisorySnapshot(product), loading: false }; },
    refresh: async () => { throw new Error('No network'); },
  } });
  assert.deepEqual(restored, []);
  const changes: object[] = [];
  const input = { ...weatherAwcPreferences.select({}), change: (patch: object) => { changes.push(patch); } };
  controller.configure(input);
  assert.deepEqual(restored, []);
  controller.configure({ ...input, awcEnabled: true, awcGridMode: 'cloudCover', awcPrepareTimeline: false });
  assert.deepEqual(restored, ['gairmet', 'sigmet', 'cwa', 'clouds']);
  assert.equal(controller.getSnapshot().preferences.awcPrepareTimeline, false);
  assert.ok(controller.getSnapshot().products.gairmet.snapshot);
  controller.configure(input);
  controller.configure({ ...input, awcEnabled: true, awcGridMode: 'cloudCover' });
  assert.equal(restored.length, 4, 'activation keeps previously restored metadata');
  controller.configure({ ...input, awcEnabled: true, awcGridMode: 'temperature' });
  assert.equal(restored.at(-1), 'winds');
  assert.equal(weatherAwcPreferences.select({ awcPrepareTimeline: 'bad' }).awcPrepareTimeline, true);
  controller.detach();
});

test('reduced forecast downloads save only neighboring cloud hours and expand without reloading the display', async t => {
  let cleanup = () => {};
  t.after(() => cleanup());
  const locks = navigator.locks;
  Object.assign(environment(t).navigator, { locks }); cacheFixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
  const fixture = gridFixture('clouds'), client = new GridClient('https://app.test/reduced-grids/');
  t.mock.method(client, 'restore', async () => ({ loading: false, manifest: fixture.manifest }));
  t.mock.method(client, 'refresh', async () => fixture.manifest);
  const requested: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init), frame = fixture.manifest.frames.find(frame => request.url.endsWith(frame.path));
    assert.ok(frame); requested.push(frame.path);
    return new Response(Uint8Array.from(Buffer.from(fixture.files[frame.path]!, 'base64')));
  });
  const controller = createWeatherController({ grids: client,
    advisories: { restore: () => ({ loading: false }), refresh: async product => advisorySnapshot(product) } });
  cleanup = () => controller.detach();
  let preferences = weatherAwcPreferences.select({ awcEnabled: true, awcGridMode: 'cloudCover', awcPrepareTimeline: false,
    awcGairmet: false, awcSigmet: false, awcConvective: false, awcCwa: false });
  const change = (patch: Partial<typeof preferences>) => {
    preferences = { ...preferences, ...patch }; controller.configure({ ...preferences, change });
  };
  const prepared = (count: number) => new Promise<void>(resolve => {
    const ready = () => controller.getSnapshot().grid.preparation?.ready === count;
    if (ready()) return resolve();
    const stop = controller.subscribe(() => { if (ready()) { stop(); resolve(); } });
  });
  change({}); controller.attach(); await prepared(2);
  assert.equal(requested.length, 2);
  assert.equal(controller.getSnapshot().grid.preparation?.total, 2);
  const shown = controller.getSnapshot().grid.data;
  controller.change({ awcPrepareTimeline: true }); await prepared(3);
  assert.equal(requested.length, 3);
  assert.equal(controller.getSnapshot().grid.data, shown);
  controller.change({ awcPrepareTimeline: false });
  assert.equal(controller.getSnapshot().grid.preparation?.total, 2);
  assert.equal(controller.getSnapshot().grid.data, shown);
});

test('pending wind discovery preserves other forecast saves', () => {
  const controller = createWeatherController({ advisories: { restore: () => ({ loading: false }), refresh: async product => advisorySnapshot(product) } });
  const state = { ...controller.getSnapshot(), preferences: weatherAwcPreferences.select({ awcEnabled: true,
    awcGairmet: false, awcSigmet: false, awcConvective: false, awcCwa: false, awcWindBarbs: true }) };
  state.wind.loading = true;
  assert.equal(forecastPreparation(state), undefined, 'selected wind loading has no full-timeline count');
  state.preferences.awcGridMode = 'cloudCover';
  state.grid.preparation = { ready: 18, total: 18, failed: 0 };
  assert.deepEqual(forecastPreparation(state), { ready: 18, total: 18, failed: 0, limited: false });
  assert.equal(forecastStreams(state).find(stream => stream.product === 'winds')?.loading, true, 'a complete cloud timeline cannot hide pending wind loading');
  state.wind.preparation = { ready: 0, total: 0, failed: 0 };
  assert.deepEqual(forecastPreparation(state), { ready: 18, total: 18, failed: 0, limited: false }, 'wind discovery preserves completed cloud saves');
  assert.equal(forecastStreams(state).find(stream => stream.product === 'winds')?.loading, true, 'unknown wind work is still pending');
});

test('temperature and barbs share preparation but wait for both requested displays, ignoring inactive errors', () => {
  const controller = createWeatherController({ advisories: { restore: () => ({ loading: false }), refresh: async product => advisorySnapshot(product) } });
  const state = { ...controller.getSnapshot(), preferences: weatherAwcPreferences.select({ awcEnabled: true,
    awcGairmet: false, awcSigmet: false, awcConvective: false, awcCwa: false, awcWindBarbs: true, awcGridMode: 'temperature' }) };
  const manifest = gridFixture('winds').manifest;
  const data = { manifest, frame: manifest.frames[0]!, values: new Float32Array(), byteLength: 0 };
  state.wind = { ...state.wind, data, preparation: { ready: 3, total: 3, failed: 0 },
    products: { ...state.wind.products, winds: { manifest, loading: false, checkedAt: Date.now() } } };
  state.windDisplay = data;
  assert.equal(forecastStreams(state).length, 1, 'temperature and barbs never double-count the shared bundle');
  assert.deepEqual(forecastPreparation(state), { ready: 3, total: 3, failed: 0, limited: false });
  assert.equal(forecastStreams(state)[0]!.rendering, true, 'ready barbs cannot hide pending temperature');
  state.gridDisplay = { data, mode: 'temperature', sld: false };
  assert.equal(forecastStreams(state)[0]!.rendering, false);
  state.windDisplay = undefined;
  assert.equal(forecastStreams(state)[0]!.rendering, true, 'ready temperature cannot hide pending barbs');
  state.windRenderError = 'Barbs failed';
  assert.equal(forecastStreams(state)[0]!.error, 'Barbs failed');
  state.preferences.awcWindBarbs = false;
  assert.equal(forecastStreams(state)[0]!.error, undefined, 'disabled renderer errors do not leak into temperature');
  assert.equal(forecastStreams(state)[0]!.rendering, false);
  state.preferences.awcGridMode = 'none';
  assert.deepEqual(forecastStreams(state), []);
  assert.equal(forecastPreparation(state), undefined);
});
