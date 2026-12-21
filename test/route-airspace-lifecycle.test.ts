import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { type TestContext } from 'node:test';
import { Hooks, hookModule } from './helpers/hooks';
import { readFileSync } from 'node:fs';
import { regionAirspaceFiles } from '../src/layers/routes/offline';
import type { SavedBundle } from '../src/offline/bundle-repository';
import type { AirspaceProfile } from '../src/layers/routes/airspace-source';
import type { TerrainProfilePath } from '../src/layers/terrain/public';
import { createLayerStore } from '../src/core/layers/store';
import type { NotamsApi, TfrDisplayArea, TfrDisplayState } from '../src/layers/notams/public';
import { profileAirspaceCrossings, type AirspaceCrossing, type ProfileAirspace } from '../src/layers/routes/profile-airspace';

type Request = { paths: TerrainProfilePath[]; signal: AbortSignal; resolve(value: AirspaceProfile): void; reject(error: Error): void };
const requests: Request[] = [];
Object.assign(globalThis, { airspaceLifecycleLoad: (paths: TerrainProfilePath[], signal: AbortSignal) =>
  new Promise<AirspaceProfile>((resolve, reject) => requests.push({ paths, signal, resolve, reject })) });
const loader = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'react') return { url: hookModule, shortCircuit: true };
  if (context.parentURL?.endsWith('/routes/use-profile-airspace.ts') && specifier === '../../core/layers/use-snapshot') {
    return { url: 'data:text/javascript,export const useLayerSnapshot = store => globalThis.testHooks.useSyncExternalStore(store.subscribe, store.getSnapshot);', shortCircuit: true };
  }
  if (context.parentURL?.endsWith('/routes/use-profile-airspace.ts') && specifier === './airspace-client') {
    return { url: 'data:text/javascript,export const loadAirspaceProfile = (...args) => globalThis.airspaceLifecycleLoad(...args); export const intersectAirspaceProfile = (...args) => globalThis.tfrLifecycleLoad(...args);', shortCircuit: true };
  }
  return next(specifier, context);
} });
const { useProfileAirspace, useProfileTfrs } = await import('../src/layers/routes/use-profile-airspace');
loader.deregister();
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const path: TerrainProfilePath[] = [{ id: 'test', coordinates: [[0, 0], [1, 0]], startNm: 0, distanceNm: 60 }];

function fixture(t: TestContext) {
  requests.length = 0;
  const hooks = new Hooks(), events = new EventTarget(), timers = new Set<() => void>();
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window'), now = Date.now;
  let clock = 1_000_000;
  Object.assign(globalThis, { testHooks: hooks });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
    setInterval: (callback: () => void) => { timers.add(callback); return callback; },
    clearInterval: (callback: () => void) => timers.delete(callback),
  } });
  Date.now = () => clock;
  t.after(() => {
    hooks.unmount(); Date.now = now;
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window');
  });
  return { render: (paths = path, active = true, bundles?: SavedBundle[]) =>
      hooks.render(() => useProfileAirspace(paths, active, undefined, bundles)),
    inventory: () => events.dispatchEvent(new Event('zlayer-offline-inventory')),
    advance: (ms: number) => { clock += ms; }, tick: () => { for (const callback of timers) callback(); },
    online: () => events.dispatchEvent(new Event('online')),
    complete: (index: number, checkedAt = 100) => requests[index]!.resolve({ crossings: [], loadedAt: clock, checkedAt, generatedAt: 100, updatedAt: [50] }),
  };
}

test('profile demand reuses fresh results, allows slow refreshes to finish, and recovers after a failed refresh', async t => {
  const f = fixture(t);
  f.render(path, false); assert.equal(requests.length, 0);
  f.render(); assert.equal(requests.length, 1);
  f.complete(0); await settle();
  assert.equal(f.render().data?.checkedAt, 100);
  f.render(path, false); f.render(); assert.equal(requests.length, 1);
  f.advance(3_600_001); f.tick(); f.render(); assert.equal(requests.length, 2);
  f.advance(60_000); f.tick(); f.online(); f.render();
  assert.equal(requests.length, 2, 'timer and reconnect must not restart an in-flight refresh');
  assert.equal(requests[1]!.signal.aborted, false);
  requests[1]!.reject(new Error('Disconnected')); await settle();
  assert.equal(f.render().error, 'Disconnected');
  f.online(); f.render(); assert.equal(requests.length, 3);
  f.complete(2, 200); await settle();
  assert.equal(f.render().data?.checkedAt, 200);
  f.advance(-1000); f.tick(); f.render(); assert.equal(requests.length, 4, 'clock rollback invalidates reuse');
});

test('a saved file repair wakes a failed profile without restarting healthy or pending work', async t => {
  const f = fixture(t);
  const airspace = { ...JSON.parse(readFileSync(new URL('./fixtures/airspace/published/manifest.json', import.meta.url), 'utf8')),
    root: 'https://feed.test/charts/airspace' };
  const bounds: SavedBundle['bounds'] = [[-123, 36, -120, 39]];
  const revision = '2026-09-03';
  const bundles: SavedBundle[] = [{ key: 'same', bounds,
    catalog: { schemaVersion: 1, revision, generatedAt: airspace.generatedAt, charts: [], navigation: [], weather: [], airspace },
    plan: { id: 'CA', title: 'CA', regionId: 'us-CA', revision, references: [], airspace: true, files: regionAirspaceFiles(airspace, bounds) } }];
  const route: TerrainProfilePath[] = [{ ...path[0]!, coordinates: [[-122.44, 37.67], [-120.98, 37.02]] }];
  const render = () => f.render(route, true, bundles);
  render();
  requests[0]!.reject(new Error('Evicted')); await settle();
  assert.equal(render().error, 'Evicted');
  f.inventory(); render(); f.inventory(); render();
  assert.equal(requests.length, 2);
  f.complete(1); await settle(); f.inventory();
  assert.ok(render().data);
  assert.equal(requests.length, 2);
});

test('route replacement, hiding and retry cancel obsolete demand and reject late completions', async t => {
  const f = fixture(t), other = [{ ...path[0]!, id: 'replacement', coordinates: [[2, 0], [3, 0]] as [number, number][] }];
  f.render(); f.render(other); assert.equal(requests[0]!.signal.aborted, true);
  f.complete(0); await settle(); assert.equal(f.render(other).data, undefined);
  f.render(other, false); assert.equal(requests[1]!.signal.aborted, true);
  f.complete(1); await settle(); assert.equal(f.render(other, false).data, undefined);
  f.render(other); assert.equal(requests.length, 3);
  f.render(other).retry(); f.render(other); assert.equal(requests[2]!.signal.aborted, true);
  f.complete(3, 300); await settle(); assert.equal(f.render(other).data?.checkedAt, 300);
  f.render([]); assert.equal(requests.length, 4); assert.equal(f.render([]).loading, false);
});


test('TFR profile reuses geometry across timing and visibility changes; unload, edits and failures reject stale worker replies', async t => {
  fixture(t);
  const hooks = new Hooks(); Object.assign(globalThis, { testHooks: hooks }); t.after(() => hooks.unmount());
  const area: TfrDisplayArea = { id: '6/1234:1', noticeId: '6/1234', title: 'Test TFR', type: 'SECURITY', name: 'Area A', text: 'Source',
    lower: 'SFC', upper: '5000 ft MSL', floor: { reference: 'AGL', value: 0, label: 'SFC' }, ceiling: { reference: 'MSL', value: 5000, label: '5000 ft MSL' },
    geometry: { type: 'Polygon', coordinates: [[[0, -1], [1, -1], [1, 1], [0, 1], [0, -1]]] },
    timing: { status: 'upcoming', startsAt: 100, endsAt: 1000 }, detailCheckedAt: 100, warning: undefined };
  const state = createLayerStore<TfrDisplayState>({ areas: [area], checkedAt: 100, loading: false, stale: false, error: undefined, reviewCount: 0 });
  const api: NotamsApi = { tfrs: state, state: createLayerStore({ queries: {}, now: 100 }),
    charted: createLayerStore([]), chartedTfrs: createLayerStore([]), contextActions: () => [],
    retain: () => () => {}, retry() {}, previewChart() { throw new Error('Profile does not preview NOTAMs'); } };
  const provider = createLayerStore<NotamsApi | undefined>(undefined);
  const calls: { paths: TerrainProfilePath[]; volumes: ProfileAirspace[]; signal: AbortSignal; resolve(data: AirspaceCrossing[]): void; reject(error: Error): void }[] = [];
  Object.assign(globalThis, { tfrLifecycleLoad: (paths: TerrainProfilePath[], volumes: ProfileAirspace[], signal: AbortSignal) =>
    new Promise<AirspaceCrossing[]>((resolve, reject) => calls.push({ paths, volumes, signal, resolve, reject })) });
  t.after(() => Reflect.deleteProperty(globalThis, 'tfrLifecycleLoad'));
  const render = (paths = path, active = true) => hooks.render(() => useProfileTfrs(paths, active, provider));
  const complete = async (index: number) => { const c = calls[index]!; c.resolve(profileAirspaceCrossings(c.paths, c.volumes)); await settle(); };
  assert.equal(render().available, false); assert.equal(calls.length, 0);
  provider.publish(api); render(); assert.equal(calls.length, 1);
  state.publish({ ...state.getSnapshot(), areas: [{ ...area, timing: { ...area.timing, status: 'active' } }] });
  render(); assert.equal(calls.length, 1, 'a clock boundary must not restart geometry preparation');
  await complete(0);
  assert.equal(render().crossings[0]!.volume.tfr!.timing.status, 'active', 'completed geometry uses the latest timing');
  const displayed = render().crossings;
  state.publish({ ...state.getSnapshot(), loading: true, stale: true, error: 'Offline' });
  assert.equal(render().crossings, displayed, 'freshness does not rebuild profile bands');
  render(path, false); assert.deepEqual(render().crossings, displayed); assert.equal(calls.length, 1, 'reopening reuses completed geometry');
  provider.publish(undefined); assert.deepEqual(render().crossings, []);
  provider.publish({ ...api }); render(); assert.equal(calls.length, 2);
  provider.publish(undefined); render(); assert.equal(calls[1]!.signal.aborted, true);
  await complete(1); assert.deepEqual(render().crossings, []);
  provider.publish({ ...api }); render();
  const other = [{ ...path[0]!, coordinates: [[0, 0], [2, 0]] as [number, number][] }];
  render(other); assert.equal(calls[2]!.signal.aborted, true);
  await complete(2); assert.deepEqual(render(other).crossings, []);
  calls[3]!.reject(new Error('Worker unavailable')); await settle(); assert.equal(render(other).error, 'Worker unavailable');
  render(other).retry(); assert.equal(render(other).loading, true); await complete(4);
  assert.equal(render(other).crossings.length, 1); assert.equal(render(other).error, undefined);
  state.publish({ ...state.getSnapshot(), areas: [] });
  assert.deepEqual(render(other).crossings, []); assert.equal(calls.length, 5, 'expiry clears without an empty worker query');
});
