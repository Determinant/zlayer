import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { MessageChannel } from 'node:worker_threads';
import { expose } from 'comlink';
import nodeEndpoint from 'comlink/dist/umd/node-adapter.js';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { FeatureCollection } from 'geojson';
import type { CatalogResponse } from '@zlayer/contracts';
import { createGlideLayer, type GlideMapInput } from '../src/layers/glide/map';
import type { GlideRequest, GlideResponse, GlideRange, GlideStatus } from '../src/layers/glide/types';

function range(origin: [number, number] | null | undefined, altitude: number | null): GlideRange | null {
  if (!origin || altitude === null) return null;
  const [x, y] = origin;
  const ring = [[x - .01, y - .01], [x + .01, y - .01], [x + .01, y + .01], [x - .01, y + .01], [x - .01, y - .01]];
  return { key: JSON.stringify([origin, altitude]), incomplete: false,
    line: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: [ring] } }] },
    area: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: [[ring]] } }] } };
}

function harness(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests: GlideRequest[] = [], workers: TestWorker[] = [], statuses: GlideStatus[] = [];
  let hold = false;
  const pending: (() => void)[] = [];
  class TestWorker extends EventTarget {
    readonly channel = new MessageChannel();
    constructor() {
      super(); workers.push(this);
      this.channel.port1.on('message', data => this.dispatchEvent(new MessageEvent('message', { data })));
      expose({ async calculate(request: GlideRequest): Promise<GlideResponse> {
        requests.push(request);
        if (hold) await new Promise<void>(resolve => pending.push(resolve));
        return { planRevision: 0, planKey: '', airportCount: 0, incomplete: false,
          point: range(request.point, request.pointAltitude), ownship: range(request.ownship, request.ownshipAltitude),
          work: { terrainSourceCells: 0, terrainCells: 0, profileCells: 0, profilesBuilt: 0, profilesReused: 0, planReused: true, footprintsReused: 0 } };
      }, cancel() {} }, nodeEndpoint(this.channel.port2));
    }
    postMessage(message: unknown, transfer: ArrayBuffer[]) { this.channel.port1.postMessage(message, transfer); }
    terminate() { this.channel.port1.close(); this.channel.port2.close(); }
  }
  let cleanup = () => {};
  t.after(() => { cleanup(); workers.forEach(worker => worker.terminate()); });
  for (const [name, value] of Object.entries({ Worker: TestWorker, window: new EventTarget(), BroadcastChannel: undefined,
    location: new URL('https://glide.test/'), document: Object.assign(new EventTarget(), { hidden: false }),
    requestAnimationFrame: (): number => 1, cancelAnimationFrame: (): void => {}, matchMedia: () => ({ matches: true }) })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name));
  }
  const handlers = new Map<string, Set<(event: unknown) => void>>(), sources = new Set<string>();
  const layers = new Map<string, { source: string }>(), visibility = new Map<string, unknown>();
  const uploads: { id: string; finish: () => void }[] = [];
  const writes: { id: string; count: number }[] = [];
  let moving = false;
  const map = {
    getZoom: () => 12, isMoving: () => moving, getCenter: () => ({ lng: 0, lat: 0 }),
    getCanvas: () => ({ clientWidth: 100, clientHeight: 100 }),
    project: ([lng, lat]: number[]) => ({ x: 50 + lng! * 500, y: 50 - lat! * 500 }),
    unproject: ([x, y]: number[]) => ({ lng: (x! - 50) / 500, lat: (50 - y!) / 500 }),
    addSource: (id: string) => sources.add(id), removeSource: (id: string) => sources.delete(id),
    getSource: (id: string) => sources.has(id) ? { setData(data: FeatureCollection) {
      writes.push({ id, count: data.features.length });
      return data.features.length ? new Promise<void>(finish => uploads.push({ id, finish })) : Promise.resolve();
    } } : undefined,
    addLayer: ({ id, source }: { id: string; source: string }) => layers.set(id, { source }),
    getLayer: (id: string) => layers.get(id), removeLayer: (id: string) => layers.delete(id),
    getLayoutProperty: (id: string) => visibility.get(id),
    setLayoutProperty: (id: string, _key: string, value: unknown) => visibility.set(id, value), setPaintProperty() {},
    on(type: string, callback: (event: unknown) => void) { const set = handlers.get(type) ?? new Set(); set.add(callback); handlers.set(type, set); },
    off(type: string, callback: (event: unknown) => void) { handlers.get(type)?.delete(callback); },
  } as unknown as MapLibreMap;
  const catalog: CatalogResponse = { schemaVersion: 1, revision: 'test', generatedAt: '2026-10-04T00:00:00Z', charts: [], navigation: [], weather: [] };
  let input: GlideMapInput = { enabled: true, airportsEnabled: false, ratio: 10, altitude: 5000, ownshipAltitude: 5000, pointAltitude: 6500, catalog, retry: 0, ownship: [0, 0] };
  const layer = createGlideLayer(status => statuses.push(status));
  const update = (patch: Partial<GlideMapInput>) => { input = { ...input, ...(patch.altitude === undefined ? {} : { ownshipAltitude: patch.altitude }), ...patch }; layer.update(input); };
  cleanup = () => layer.unmount(); update({}); layer.mount(map);
  const settle = async () => { for (let i = 0; i < 10; i++) await setImmediate(); };
  const advance = async (ms: number) => { t.mock.timers.tick(ms); await settle(); };
  const fire = (type: string, event: unknown = {}) => handlers.get(type)?.forEach(callback => callback(event));
  return { layer, map, requests, uploads, writes, statuses, handlers, update, settle, advance, fire,
    moving(value: boolean) { moving = value; }, hold(value: boolean) { hold = value; }, release() { pending.shift()?.(); } };
}

test('manual and flight updates preserve independent ranges and reject obsolete altitude replies without starving the worker', async t => {
  const h = harness(t);
  h.update({ point: [.02, 0] }); await h.advance(250);
  h.uploads.forEach(upload => upload.finish()); await h.settle();
  const count = (id: string) => h.uploads.filter(upload => upload.id === id).length;
  const shipUploads = count('glide-ownship'), pointUploads = count('glide-point-range');
  h.update({ pointAltitude: 5500 }); await h.advance(250);
  assert.equal(count('glide-ownship'), shipUploads, 'manual slider leaves the ownship sources alone');
  assert.equal(count('glide-point-range'), pointUploads + 1);
  h.uploads.forEach(upload => upload.finish()); await h.settle();
  h.hold(true);
  h.update({ altitude: 6000 }); await h.advance(250);
  h.update({ altitude: 7000 }); await h.advance(250);
  assert.equal(h.requests.length, 3, 'a new height queues behind the running calculation');
  h.release(); await h.settle();
  assert.equal(h.requests.length, 4); assert.equal(h.requests.at(-1)!.altitude, 7000);
  assert.equal(count('glide-ownship'), shipUploads, 'the old altitude never reappears');
  assert.equal(count('glide-point-range'), pointUploads + 1, 'flight changes leave the manual sources alone');
  h.release(); await h.settle();
  assert.equal(count('glide-ownship'), shipUploads + 1);
  h.uploads.forEach(upload => upload.finish()); await h.settle();
  h.hold(false); h.update({ altitude: null }); await h.advance(250);
  assert.equal(h.requests.at(-1)!.ownship, null);
  assert.equal(h.statuses.at(-1)!.ownship, 'altitude');
  assert.equal(count('glide-point-range'), pointUploads + 1);
  const requests = h.requests.length;
  await h.advance(60_000); assert.equal(h.requests.length, requests, 'missing altitude never creates a polling loop');
});

test('GPS height jitter is bounded by the last calculated altitude and never suppresses route edits', async t => {
  const h = harness(t);
  h.update({ altitudeSource: 'gps' }); await h.advance(250);
  h.uploads.forEach(upload => upload.finish()); await h.settle();
  for (const altitude of [5001, 4990, 5024]) { h.update({ altitude }); await h.advance(250); }
  assert.equal(h.requests.length, 1);
  h.update({ altitude: 5025 }); await h.advance(250);
  assert.equal(h.requests.length, 2); assert.equal(h.requests.at(-1)!.altitude, 5025);
  h.update({ altitude: 5030, altitudeSource: 'route' }); await h.advance(250);
  assert.equal(h.requests.at(-1)!.altitude, 5030, 'switching source takes effect exactly');
  h.update({ altitude: 5031 }); await h.advance(250);
  assert.equal(h.requests.at(-1)!.altitude, 5031, 'route planning has no GPS tolerance');
});

test('live position and height updates replace a retained ring without blanking; accumulated changes retire it', async t => {
  const h = harness(t);
  h.update({ altitudeSource: 'gps' }); await h.advance(250);
  h.uploads.forEach(upload => upload.finish()); await h.settle();
  h.writes.length = 0; h.hold(true);
  h.update({ ownship: [.00045, 0], altitude: 4975 }); await h.advance(250);
  assert.equal(h.requests.length, 2);
  assert.equal(h.writes.length, 0, 'a nearby descending fix must not upload empty ring sources');
  assert.equal(h.statuses.at(-1)!.ownship, 'ready', 'the completed range remains displayed during refresh');
  h.release(); await h.settle();
  assert.deepEqual(h.writes.map(w => w.count), [1, 1], 'replacement goes directly to fill and outline');
  h.uploads.forEach(upload => upload.finish()); await h.settle(); h.writes.length = 0;
  h.update({ ownship: [.0009, 0], altitude: 4950 }); await h.advance(250);
  assert.equal(h.writes.length, 0);
  h.update({ ownship: [.0013, 0], altitude: 4925 }); await h.advance(250);
  assert.deepEqual(h.writes.map(w => w.count), [0, 0], 'bounds use the published origin and height, never the previous incoming fix');
  h.release(); await h.settle();
  assert.ok(h.writes.every(w => !w.count), 'a late reply at the old height cannot restore the cleared ring');
  h.release(); await h.settle();
  assert.deepEqual(h.writes.slice(-2).map(w => w.count), [1, 1]);
  h.hold(false); h.update({ ownship: null, altitude: null });
  assert.deepEqual(h.writes.slice(-2).map(w => w.count), [0, 0], 'GPS loss still clears immediately');
});

test('route-backed ownship height follows the accepted position, while profile edits apply immediately', async t => {
  const h = harness(t);
  const routeProfile = [{ line: [[.49, .5], [.51, .5]] as [[number, number], [number, number]], fromFt: 3000, toFt: 5000 }];
  h.update({ altitudeSource: 'route', routeProfile, ownshipAltitude: 4000 }); await h.advance(250);
  h.uploads.forEach(upload => upload.finish()); await h.settle();
  for (const offset of [.00001, -.00005, .0002]) {
    h.update({ ownship: [offset, 0], ownshipAltitude: 4000 + offset * 100 }); await h.advance(250);
  }
  assert.equal(h.requests.length, 1, 'sub-25 m drift cannot invalidate through interpolated height');
  h.update({ routeProfile: [{ ...routeProfile[0]!, fromFt: 2000 }], ownshipAltitude: 3500 }); await h.advance(250);
  assert.equal(h.requests.length, 2, 'profile edits are detected even when maximum altitude stays unchanged');
  assert.equal(h.requests.at(-1)!.ownshipAltitude, 3500);
  h.update({ ownship: [.0003, 0], ownshipAltitude: 3501 }); await h.advance(250);
  assert.equal(h.requests.length, 3);
  assert.deepEqual(h.requests.at(-1)!.ownship, [.0003, 0]);
  assert.equal(h.requests.at(-1)!.ownshipAltitude, 3501);
});

test('ownship upload failure and remount release animation backpressure without waiting for old promises', async t => {
  const h = harness(t);
  await h.advance(180);
  assert.equal(h.requests.length, 1); assert.equal(h.uploads.length, 2);
  h.fire('error', { sourceId: 'glide-ownship', error: new Error('Source failed without settling') });
  assert.equal(h.statuses.at(-1)!.state, 'error');
  await h.advance(100);
  assert.equal(h.uploads.length, 4, 'fill and outline receive one retained-data retry');
  h.uploads[2]!.finish(); h.uploads[3]!.finish(); await h.settle();
  assert.equal(h.statuses.at(-1)!.state, 'ready');
  h.update({ ownship: [.0004, 0] }); await h.advance(250);
  assert.equal(h.requests.length, 2); assert.equal(h.uploads.length, 6, 'the next fix publishes while the failed original promises are unresolved');
  h.uploads[0]!.finish(); h.uploads[1]!.finish(); await h.settle();
  assert.equal(h.statuses.at(-1)!.state, 'ready');
  h.layer.unmount(); h.layer.mount(h.map); await h.advance(180);
  assert.equal(h.requests.length, 3); assert.equal(h.uploads.length, 8, 'the same adapter can remount with an old upload still pending');
  h.uploads[4]!.finish(); h.uploads[5]!.finish(); await h.settle();
  h.uploads[6]!.finish(); h.uploads[7]!.finish(); await h.settle();
  assert.equal(h.statuses.at(-1)!.state, 'ready');
});

test('range demand deferred by camera motion resumes on idle and does no recurring work', async t => {
  const h = harness(t);
  h.moving(true); await h.advance(180);
  assert.equal(h.requests.length, 0);
  h.fire('idle'); await h.advance(180); assert.equal(h.requests.length, 0);
  h.moving(false); h.fire('idle'); await h.advance(180);
  assert.equal(h.requests.length, 1);
  h.uploads.forEach(upload => upload.finish()); await h.settle();
  h.fire('idle'); await h.advance(60_000);
  assert.equal(h.requests.length, 1, 'source idle events do not recalculate terrain');
  h.moving(true); h.fire('movestart'); h.moving(false); h.fire('idle'); await h.advance(180);
  assert.equal(h.requests.length, 2, 'a gesture without moveend retains its demand');
  h.moving(true); h.fire('movestart'); h.update({ enabled: false });
  h.moving(false); h.fire('idle'); await h.advance(1000);
  assert.equal(h.requests.length, 2, 'disable discards deferred demand');
  h.layer.unmount();
  assert.ok([...h.handlers.values()].every(set => !set.size));
});
