import assert from 'node:assert/strict';
import test from 'node:test';
import type { GlobalPressureArtifact } from '@zlayer/contracts';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { WeatherController, WeatherState } from '../src/layers/weather-awc/controller';
import { GlobalPressureClient } from '../src/layers/weather-awc/progs/pressure-client';
import { mountGlobalPressureMap, PRESSURE_LAYERS } from '../src/layers/weather-awc/progs/pressure-map';
import { weatherAwcPreferences } from '../src/layers/weather-awc/preferences';
import { cacheFixture } from './helpers/cache';
import { pressureFixture } from './fixtures/global-pressure';

test('pressure discovery loads only metadata; selected frames authenticate, reuse saved bytes offline and report gaps', async t => {
  cacheFixture(t);
  const storage = new Map<string, string>(), navigator = { onLine: true, locks: globalThis.navigator.locks };
  for (const [name, value] of Object.entries({ navigator, window: { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value),
  } } })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : Reflect.deleteProperty(globalThis, name));
  }
  const { catalog, files } = pressureFixture(Date.now()), requests: string[] = [];
  let corrupt = false;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname; requests.push(path);
    if (path.endsWith('/global-pressure.json')) return Response.json(catalog);
    const bytes = files.get(path.split('/').at(-1)!); assert.ok(bytes);
    return new Response(Uint8Array.from(corrupt ? Buffer.alloc(bytes.length) : bytes));
  });
  const signal = new AbortController().signal, client = new GlobalPressureClient('https://pressure.test/api/weather/progs/');
  assert.deepEqual(await client.refresh(signal), catalog); assert.equal(requests.length, 1);
  const first = await client.load(catalog.frames[0]!, signal); assert.equal(first.validTime, catalog.runTime);
  assert.equal(requests.length, 2); assert.equal(await client.load(catalog.frames[0]!, signal), first);
  for (const patch of [{ validTime: first.validTime + 3600_000 }, { leadHours: 3 }, { sourceHash: 'b'.repeat(64) }, { byteLength: 1 }])
    await assert.rejects(client.load({ ...catalog.frames[0]!, ...patch }, signal), /identity mismatch/);
  client.release(); navigator.onLine = false;
  assert.equal((await client.load(catalog.frames[0]!, signal)).validTime, first.validTime);
  await assert.rejects(client.load(catalog.frames[1]!, signal)); assert.equal(requests.length, 2);
  assert.equal(client.restore().restored, true, 'a saved catalog is explicit unverified metadata');
  navigator.onLine = true; corrupt = true;
  await assert.rejects(client.load(catalog.frames[1]!, signal), /checksum/);
  corrupt = false; assert.equal((await client.load(catalog.frames[1]!, signal)).leadHours, 3);
});

test('global pressure hides during frame changes, rejects late acceptance, releases resources and recovers after source failure', async () => {
  const { catalog, files } = pressureFixture(Date.now());
  let frame = catalog.frames[0]!, accept!: () => void, pending!: () => void;
  const sources = new Set<string>(), layers = new Map<string, string>();
  const handlers = new Set<(event: unknown) => void>();
  const map = { on: (_: string, fn: (e: unknown) => void) => handlers.add(fn), off: (_: string, fn: (e: unknown) => void) => handlers.delete(fn),
    getSource: (id: string) => sources.has(id) ? { setData: () => new Promise<void>(resolve => { accept = resolve; }) } : undefined,
    getLayer: (id: string) => layers.has(id), addSource: (id: string) => sources.add(id), removeSource: (id: string) => sources.delete(id),
    addLayer: ({ id }: { id: string }) => layers.set(id, 'none'), removeLayer: (id: string) => layers.delete(id),
    setLayoutProperty: (id: string, _: string, value: string) => layers.set(id, value),
  } as unknown as MapLibreMap;
  const state = { preferences: weatherAwcPreferences.select({ awcEnabled: true, awcProgs: true }), progsRetry: 0,
    pressure: { snapshot: catalog, loading: false }, pressureDisplay: { loading: false } } as WeatherState;
  const controller = { getSnapshot: () => state, pressureSelection: () => frame,
    loadPressure: async (file: typeof frame, _signal: AbortSignal, onReady?: (value: GlobalPressureArtifact) => void) => {
      const value = JSON.parse(files.get(file.path)!.toString()); onReady?.(value); await new Promise<void>(resolve => { pending = resolve; }); return value;
    }, setPressureDisplay: (display: WeatherState['pressureDisplay']) => { state.pressureDisplay = display; },
  } as unknown as WeatherController;
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const renderer = mountGlobalPressureMap(map, controller, 'anchor'); renderer.update(); pending(); await flush();
  const previousAccept = accept; frame = catalog.frames[1]!; renderer.update();
  assert.equal(state.pressureDisplay.validTime, undefined); previousAccept(); await flush();
  assert.equal(state.pressureDisplay.validTime, undefined);
  accept(); await flush();
  assert.equal(state.pressureDisplay.validTime, frame.validTime, 'map acceptance does not wait for optional persistence');
  pending(); await flush();
  assert.equal(state.pressureDisplay.validTime, frame.validTime); assert.equal(layers.get(PRESSURE_LAYERS[0]), 'visible');
  for (const handler of handlers) handler({ sourceId: 'weather-awc-global-pressure', error: new Error('source failed') });
  assert.equal(state.pressureDisplay.validTime, undefined); assert.match(state.pressureDisplay.error!, /source failed/);
  state.progsRetry++; renderer.update(); pending(); await flush(); accept(); await flush();
  assert.equal(state.pressureDisplay.validTime, frame.validTime);
  state.preferences.awcProgsIsobars = false; renderer.update();
  assert.equal(sources.size + layers.size, 0); assert.equal(state.pressureDisplay.validTime, undefined);
  renderer.destroy(); assert.equal(handlers.size, 0);
});
