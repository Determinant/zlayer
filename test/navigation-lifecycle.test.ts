import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import type { CatalogResponse, ChartRecord } from '@zlayer/contracts';
import { Hooks, hookModule } from './helpers/hooks';
import { deferred } from './helpers/deferred';
import { createWorkspaceReadContext } from '../src/workspace/read-context';
import { loadRouteResources } from '../src/layers/routes/resources';
import { fetchNavigation } from '../src/layers/navdata/api';

const loader = registerHooks({ resolve(specifier, context, next) {
  return specifier === 'react' ? { url: hookModule, shortCircuit: true } : next(specifier, context);
} });
const { useNavigationData } = await import('../src/layers/navdata/data/use-data');
const { useNavigationSearch } = await import('../src/layers/navdata/search/use-search');
const { useNavDataController } = await import('../src/layers/navdata/use-controller');
loader.deregister();
const globals = globalThis as unknown as { testHooks: Hooks; window: unknown };
const visibility = { airports: true, fixes: false, navaids: false, 'vfr-waypoints': false };
const catalog = (url: string): CatalogResponse => ({ schemaVersion: 1, revision: '2026-09-03',
  generatedAt: '2026-09-16T00:00:00Z', charts: [], weather: [], navigation: [{
    id: 'airports', title: 'Airports', url, count: 1, sourceCount: 1, minZoom: 0,
  }] });
const document = (ident: string) => ({ type: 'FeatureCollection', metadata: { effectiveDate: '2026-09-03', source: 'FAA' },
  features: [{ type: 'Feature', id: ident, properties: { ident, name: ident }, geometry: { type: 'Point', coordinates: [0, 0] } }] });

function setup(t: test.TestContext) {
  const hooks = new Hooks();
  globals.testHooks = hooks;
  const original = globals.window;
  globals.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  t.after(() => { hooks.unmount(); globals.window = original; });
  return hooks;
}

test('cold navigation editions share two read slots while duplicate consumers share one request', async t => {
  const releases: (() => void)[] = [];
  let active = 0, peak = 0, calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++; active++; peak = Math.max(peak, active);
    await new Promise<void>(resolve => releases.push(resolve)); active--;
    return Response.json(document('SHARED'));
  });
  const reads = Array.from({ length: 8 }, (_, i) => {
    const current = catalog(`https://charts.test/admission/${i}`);
    return fetchNavigation(current.navigation[0]!, current.revision, []);
  });
  const duplicate = fetchNavigation(catalog('https://charts.test/admission/0').navigation[0]!, '2026-09-03', []);
  await tick(); assert.equal(calls, 2);
  for (let i = 0; i < 4; i++) { releases.splice(0).forEach(release => release()); await tick(); }
  const values = await Promise.all(reads);
  assert.equal(await duplicate, values[0]); assert.equal(calls, 8); assert.equal(peak, 2);
});

test('an old navigation request cannot replace a newer export; coverage is part of identity', async t => {
  const hooks = setup(t);
  let releaseOld!: (response: Response) => void;
  t.mock.method(globalThis, 'fetch', async (url: unknown) => String(url).endsWith('/old')
    ? new Promise<Response>(resolve => { releaseOld = resolve; }) : Response.json(document('NEW')));
  let current = catalog('https://charts.test/lifecycle/old');
  const render = () => hooks.render(() => useNavigationData(current, visibility));
  render(); await tick();
  current = catalog('https://charts.test/lifecycle/new');
  render(); await tick();
  assert.equal(render().data.airports?.features[0]?.properties.ident, 'NEW');
  releaseOld(Response.json(document('OLD'))); await tick();
  assert.equal(render().data.airports?.features[0]?.properties.ident, 'NEW');
  current = { ...current, charts: [{ bounds: [10, 10, 20, 20] } as ChartRecord] };
  assert.equal(render().data.airports, undefined, 'old coverage is hidden immediately');
  await tick();
  assert.equal(render().data.airports?.features.length, 0, 'the same URL is reprojected for new coverage');
});

test('returning focus keeps ready navigation data stable', async t => {
  const hooks = setup(t);
  const current = catalog('https://charts.test/focus/airports');
  t.mock.method(globalThis, 'fetch', async () => Response.json(document('FOCUS')));
  const render = () => hooks.render(() => useNavigationData(current, visibility));
  render(); await tick();
  const ready = render();
  assert.equal(ready.loadState.airports, 'ready');
  for (let i = 0; i < 3; i++) {
    (globals.window as EventTarget).dispatchEvent(new Event('focus'));
    render(); await tick();
    const after = render();
    assert.equal(after.loadState.airports, 'ready');
    assert.strictEqual(after.data, ready.data, 'focus must not republish map sources');
  }
});

test('initial loading includes pending airways and settles when an optional feed fails', async t => {
  const hooks = setup(t);
  const current = { ...catalog('https://charts.test/startup/airports'), airways: {
    id: 'airways' as const, title: 'Airways', count: 0, sourceCount: 0, url: 'https://charts.test/startup/airways',
  } };
  let release!: (response: Response) => void;
  t.mock.method(globalThis, 'fetch', async (url: unknown) => String(url).endsWith('/airways')
    ? new Promise<Response>(resolve => { release = resolve; }) : Response.json(document('READY')));
  const enabled = { ...visibility, fixes: true };
  const render = () => hooks.render(() => useNavigationData(current, enabled));
  assert.equal(render().loading, true, 'loading starts before passive effects publish per-layer state');
  await tick();
  assert.equal(render().loadState.airports, 'ready');
  assert.equal(render().loading, true, 'airways are still initializing');
  release(new Response(null, { status: 503 }));
  await tick();
  assert.equal(render().loading, false, 'an unavailable optional feed must not hold the loading screen');
  assert.equal(render().data.airports?.features[0]?.properties.ident, 'READY');
});

test('PIREP fix-reference demand loads fixes without requesting unrelated airway topology', async t => {
  const hooks = setup(t), calls: string[] = [];
  const current = catalog('https://charts.test/pireps/fixes');
  current.navigation = [{ ...current.navigation[0]!, id: 'fixes', title: 'Fixes' }];
  current.airways = { id: 'airways', title: 'Airways', count: 0, sourceCount: 0, url: 'https://charts.test/pireps/airways' };
  t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    calls.push(String(url));
    return String(url).endsWith('/airways') ? new Response(null, { status: 503 }) : Response.json(document('FORCK'));
  });
  let demand = { ...visibility, airports: false };
  const render = () => hooks.render(() => useNavigationData(current, demand, ['fixes']));
  render(); await tick();
  const ready = render();
  assert.equal(ready.data.fixes?.features[0]?.properties.ident, 'FORCK');
  assert.equal(ready.loading, false); assert.equal(ready.airways, undefined);
  assert.deepEqual(calls, ['https://charts.test/pireps/fixes']);
  demand = { ...demand, fixes: true }; assert.equal(render().loading, true); await tick();
  assert.equal(render().loading, false);
  assert.equal(render().data.fixes, ready.data.fixes, 'enabling map airways reuses the same fix references');
  assert.deepEqual(calls, ['https://charts.test/pireps/fixes', 'https://charts.test/pireps/airways']);
});

test('toggling fixes does not restart an active airport layer', async t => {
  const hooks = setup(t), current = catalog('https://charts.test/visibility/airports');
  current.navigation.push({ ...current.navigation[0]!, id: 'fixes', url: 'https://charts.test/visibility/fixes' });
  t.mock.method(globalThis, 'fetch', async () => Response.json(document('READY')));
  let demand = visibility;
  const render = () => hooks.render(() => useNavigationData(current, demand));
  render(); await tick();
  const first = render().data.airports;
  assert.ok(first);
  demand = { ...visibility, fixes: true };
  render();
  const adding = render();
  assert.equal(adding.loadState.fixes, 'loading');
  assert.equal(adding.loadState.airports, 'ready');
  await tick();
  demand = visibility;
  render();
  assert.equal(render().loadState.airports, 'ready');
  assert.equal(render().data.airports, first);
});

test('search keeps airport matches when another navigation product is unavailable', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hooks = setup(t);
  const current = catalog('https://charts.test/search/airports');
  current.navigation.push({ ...current.navigation[0]!, id: 'fixes', url: 'https://charts.test/search/fixes' });
  t.mock.method(globalThis, 'fetch', async (url: unknown) => String(url).endsWith('/fixes')
    ? new Response(null, { status: 503 }) : Response.json(document('KMGM')));
  const render = () => hooks.render(() => useNavigationSearch(current, 'KMGM', undefined));
  render(); t.mock.timers.tick(120); await tick();
  assert.equal(render().results[0]?.feature.properties.ident, 'KMGM');
  assert.deepEqual(render().unavailable, ['fixes']);
  assert.equal(render().loading, false);
});

test('station searches wait for the debounced query and disappear when navigation unloads', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hooks = setup(t), current = { ...catalog('unused'), navigation: [] };
  let reads = 0;
  const stations = { type: 'FeatureCollection' as const, features: [{ type: 'Feature' as const,
    geometry: { type: 'Point' as const, coordinates: [0, 0] as [number, number] },
    properties: { icaoId: 'EGLL', get name() { reads++; return 'Heathrow'; } } }],
    meta: { layer: 'airports' as const, revision: 'test', returned: 1, truncated: false } };
  const render = (query: string, enabled = true) => hooks.render(() => useNavigationSearch(enabled ? current : undefined, query, undefined, stations));
  render('EG'); t.mock.timers.tick(100);
  render('EGL'); t.mock.timers.tick(100);
  assert.deepEqual(render('EGL').results, []);
  assert.equal(reads, 0);
  t.mock.timers.tick(20);
  assert.equal(render('EGL').results.length, 1);
  assert.deepEqual(render('EGL', false).results, []);
});

test('search publishes each ready feed and keeps tied matches in catalog order', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hooks = setup(t);
  const current = catalog('https://charts.test/progressive/airports');
  current.navigation.push({ ...current.navigation[0]!, id: 'fixes', url: 'https://charts.test/progressive/fixes' });
  let release!: (response: Response) => void;
  t.mock.method(globalThis, 'fetch', async (url: unknown) => String(url).endsWith('/airports')
    ? new Promise<Response>(resolve => { release = resolve; }) : Response.json(document('MATCH')));
  const render = () => hooks.render(() => useNavigationSearch(current, 'MATCH', undefined));
  assert.equal(render().loading, true);
  t.mock.timers.tick(120); await tick();
  assert.deepEqual(render().results.map(result => result.layer), ['fixes']);
  assert.equal(render().loading, true);
  assert.deepEqual(render().unavailable, [], 'pending feeds are not reported as unavailable');
  const fix = render().results[0]!;
  release(Response.json(document('MATCH'))); await tick();
  assert.deepEqual(render().results.map(result => result.layer), ['airports', 'fixes']);
  assert.equal(render().results[1], fix, 'the second publication reuses the first feed’s ranking');
  assert.equal(render().loading, false);
});

test('pending search responses cannot restore a replaced query or a cleared search', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hooks = setup(t);
  const current = catalog('https://charts.test/pending-search/airports');
  current.navigation.push({ ...current.navigation[0]!, id: 'fixes', url: 'https://charts.test/pending-search/fixes' });
  let release!: (response: Response) => void;
  t.mock.method(globalThis, 'fetch', async (url: unknown) => String(url).endsWith('/fixes')
    ? new Promise<Response>(resolve => { release = resolve; }) : Response.json(document('MATCH')));
  let query = 'MATCH';
  const render = () => hooks.render(() => useNavigationSearch(current, query, undefined));
  render(); t.mock.timers.tick(120); await tick();
  assert.equal(render().results.length, 1);
  query = 'OTHER';
  assert.deepEqual(render().results, []);
  t.mock.timers.tick(120); await tick();
  assert.deepEqual(render().results, []);
  assert.equal(render().loading, true);
  query = '';
  assert.equal(render().loading, false);
  release(Response.json(document('OTHER'))); await tick();
  assert.deepEqual(render().results, []);
  assert.equal(render().loading, false);
  assert.deepEqual(render().unavailable, []);
});

test('search hides the previous export immediately when its catalog changes with the query unchanged', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hooks = setup(t);
  let release!: (response: Response) => void;
  t.mock.method(globalThis, 'fetch', async (url: unknown) => String(url).endsWith('/new')
    ? new Promise<Response>(resolve => { release = resolve; }) : Response.json(document('MATCH_OLD')));
  let current = catalog('https://charts.test/search-source/old');
  const render = () => hooks.render(() => useNavigationSearch(current, 'MATCH', undefined));
  render(); t.mock.timers.tick(120); await tick();
  assert.equal(render().results[0]?.feature.id, 'MATCH_OLD');

  current = catalog('https://charts.test/search-source/new');
  assert.deepEqual(render().results, [], 'the old export is not selectable under the new catalog');
  t.mock.timers.tick(120); await tick();
  assert.deepEqual(render().results, [], 'results stay empty while the new export is pending');
  release(Response.json(document('MATCH_NEW'))); await tick();
  assert.equal(render().results[0]?.feature.id, 'MATCH_NEW');

  current = { ...current, charts: [{ bounds: [10, 10, 20, 20] } as ChartRecord] };
  assert.deepEqual(render().results, [], 'a coverage change also invalidates results');
  t.mock.timers.tick(120); await tick();
  assert.deepEqual(render().results, []);
});

test('a ready national route cannot populate a pending or failed saved map region', async t => {
  const hooks = setup(t);
  const page = new EventTarget();
  Object.assign(page, { visibilityState: 'hidden' });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page });
  t.after(() => previous ? Object.defineProperty(globalThis, 'document', previous) : Reflect.deleteProperty(globalThis, 'document'));
  const national = catalog('https://charts.test/owner/national');
  const saved = { ...catalog('https://charts.test/owner/saved'), revision: '2026-08-06' };
  const context = createWorkspaceReadContext(national, [
    { catalog: national, key: 'newer', bounds: [[20, 20, 21, 21]],
      plan: { id: 'newer', title: 'Newer', regionId: 'newer', revision: national.revision, files: [], references: [] } },
    { catalog: saved, key: 'owner', bounds: [[-1, -1, 1, 1]],
      plan: { id: 'owner', title: 'Owner', regionId: 'owner', revision: saved.revision, files: [], references: [] } },
  ]);
  const pending = deferred<Response>();
  t.mock.method(globalThis, 'fetch', async (url: unknown) => String(url).endsWith('/saved')
    ? pending.promise : Response.json(document('NATIONAL')));
  const render = () => hooks.render(() => useNavDataController({ catalog: context, enabled: true, routesEnabled: true,
    savedVisibility: visibility, references: [], metars: undefined }));
  render();
  const route = await loadRouteResources(context.routing, 'plan');
  assert.equal(route.data.airports?.features[0]?.id, 'NATIONAL');
  assert.equal(render().startup.loading, true);
  assert.equal(render().input.data.airports, undefined);
  pending.resolve(new Response(null, { status: 503 })); await tick();
  assert.equal(render().startup.issues[0]?.regionId, 'owner');
  assert.deepEqual(render().input.data.airports?.features, []);
});

test('reference-only requests do not delay or degrade map readiness and release unused layers', async t => {
  const hooks = setup(t), current = catalog('https://charts.test/consumers/airports');
  for (const id of ['navaids', 'fixes', 'vfr-waypoints'] as const) current.navigation.push({
    ...current.navigation[0]!, id, url: 'https://charts.test/consumers/' + id });
  const pending = deferred<Response>();
  t.mock.method(globalThis, 'fetch', async (url: unknown) => String(url).endsWith('/navaids')
    ? pending.promise : Response.json(document('READY')));
  const render = (map = visibility) => hooks.render(() => useNavigationData(current, map, ['airports', 'navaids']));
  render(); await tick();
  const ready = render();
  assert.equal(ready.loading, false);
  assert.deepEqual(ready.loadState, { airports: 'ready' });
  pending.resolve(new Response(null, { status: 503 })); await tick();
  assert.deepEqual(render().issues, []);
  assert.equal(render({ ...visibility, navaids: true }).issues[0]?.layer, 'navaids');
  const all = { ...visibility, fixes: true, 'vfr-waypoints': true };
  render(all); await tick();
  assert.ok(render(all).data.fixes && render(all).data['vfr-waypoints']);
  const off = { ...visibility, airports: false };
  assert.deepEqual(Object.keys(render(off).data), ['airports']);
  assert.equal(render(off).data.airports, ready.data.airports);
  assert.equal(render(all).data.fixes, undefined, 'a released layer must reacquire its view');
});

test('regional map reads retain healthy data and retry the missing source after an inventory repair', async t => {
  const hooks = setup(t);
  const browsing = catalog('https://charts.test/repair/browsing');
  const saved = catalog('https://charts.test/repair/saved');
  const current = createWorkspaceReadContext(browsing, [{ catalog: saved, key: 'repair-region', bounds: [[-1, -1, 1, 1]],
    plan: { id: 'repair-region', title: 'Test region', regionId: 'test-region', revision: saved.revision, files: [], references: [] } }]);
  browsing.navigation[0]!.sourceCount = 2;
  saved.navigation[0]!.sourceCount = 2;
  let missing = true, savedCalls = 0, browsingCalls = 0;
  t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    if (String(input) === saved.navigation[0]!.url) {
      savedCalls++;
      if (missing) throw new TypeError('Temporarily unavailable');
    } else browsingCalls++;
    const data = document('SAVED');
    data.features.push({ ...data.features[0]!, id: 'BROWSE', properties: { ident: 'BROWSE', name: 'BROWSE' },
      geometry: { type: 'Point', coordinates: [10, 10] } });
    return Response.json(data);
  });
  const render = () => hooks.render(() => useNavigationData(current, visibility));
  render(); await tick();
  assert.equal(render().loadState.airports, 'partial');
  assert.deepEqual(render().data.airports?.features.map(feature => feature.id), ['BROWSE']);
  assert.equal(render().data.airports?.meta.truncated, true);
  assert.equal(render().issues[0]!.regionId, 'test-region');
  missing = false;
  (globals.window as EventTarget).dispatchEvent(new Event('zlayer-offline-inventory'));
  render(); await tick();
  assert.equal(render().loadState.airports, 'ready');
  assert.equal(render().data.airports?.features.length, 2);
  assert.equal(render().data.airports?.meta.truncated, false);
  assert.deepEqual(render().issues, []);
  assert.equal(savedCalls, 2);
  assert.equal(browsingCalls, 1);
});

test('unloading navigation drops hook-owned collections before reactivation', async t => {
  const hooks = setup(t);
  const source = catalog('https://charts.test/unload/airports');
  let current: CatalogResponse | undefined = source;
  t.mock.method(globalThis, 'fetch', async () => Response.json(document('RELOAD')));
  const render = () => hooks.render(() => useNavigationData(current, visibility));
  render(); await tick();
  assert.equal(render().data.airports?.features.length, 1);
  current = undefined; render(); render();
  current = source;
  assert.equal(render().data.airports, undefined, 'unloaded state cannot retain the previous collection');
  await tick();
  assert.equal(render().data.airports?.features.length, 1, 'reload can reuse the shared immutable cache');
});

test('weather refresh enriches ranked airport matches without rescoring navigation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hooks = setup(t), current = catalog('https://charts.test/weather-search/airports');
  current.navigation.push({ ...current.navigation[0]!, id: 'fixes', url: 'https://charts.test/weather-search/fixes' });
  t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    const value = document('KSFO');
    if (String(url).endsWith('airports')) Object.assign(value.features[0]!.properties, { kind: 'landing-facility', icaoId: 'KSFO' });
    return Response.json(value);
  });
  let metars = { type: 'FeatureCollection' as const, features: [{ type: 'Feature' as const,
    geometry: { type: 'Point' as const, coordinates: [-122, 37] as [number, number] },
    properties: { id: 'KSFO', obsTime: '2026-09-27T18:00:00Z', fltcat: 'VFR' },
  }] };
  const render = () => hooks.render(() => useNavigationSearch(current, 'KSFO', metars));
  render(); t.mock.timers.tick(120); await tick();
  const first = render().results, fix = first.find(result => result.layer === 'fixes')!;
  let reads = 0;
  Object.defineProperty(fix.feature.properties, 'name', { configurable: true, enumerable: true, get() { reads++; return 'KSFO'; } });
  metars = { ...metars, features: metars.features.map(report => ({ ...report, properties: { ...report.properties, fltcat: 'IFR' } })) };
  const next = render().results;
  assert.equal(reads, 0, 'weather cannot trigger another national search');
  assert.equal(next.find(result => result.layer === 'fixes'), fix);
  assert.equal(next.find(result => result.layer === 'airports')?.feature.properties.flightCategory, 'IFR');
  assert.deepEqual(next.map(result => result.layer), first.map(result => result.layer));
});

test('coordinate search cancels pending feed work and resolves without network or station data', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hooks = setup(t), current = catalog('https://charts.test/coordinate/airports');
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(document('KSFO')));
  const render = (query: string) => hooks.render(() => useNavigationSearch(current, query, undefined));
  assert.equal(render('KSFO').loading, true);
  const gps = render(' 37.75, -122.5 ');
  assert.equal(gps.loading, false);
  assert.equal(gps.results.length, 1);
  assert.equal(gps.results[0]?.layer, 'coordinate');
  assert.deepEqual(gps.results[0]?.feature.geometry.coordinates, [-122.5, 37.75]);
  t.mock.timers.tick(500); await tick();
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(render('91.0, -122.5').results, []);
  assert.deepEqual(render('KSFO').results, []);
});
