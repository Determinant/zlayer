import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import { calculateFlightProfile, createRouteResolver, DEFAULT_ROUTE_PROFILE, emptyRoutePlan } from '@zlayer/domain';
import type { RoutePlan } from '@zlayer/domain';
import type { CatalogReadSource } from '../src/workspace/read-context';
import type { MapContributionContext } from '../src/core/map/contribution';
import { PluginRegistry, PluginScope } from '../src/core/layers/bridge';
import { createRoutesPlugin } from '../src/layers/routes/plugin';
import { createTerrainPlugin } from '../src/layers/terrain/plugin';
import { createObstructionsPlugin } from '../src/layers/obstructions/plugin';
import { createGlidePlugin } from '../src/layers/glide/plugin';
import { createOwnshipPlugin } from '../src/layers/ownship/plugin';
import { createLayerStore } from '../src/core/layers/store';
import type { GpsSnapshot } from '../src/core/gps/service';
import type { GlideMapInput } from '../src/layers/glide/map';
import type { WorkspacePluginApis } from '../src/workspace/plugin-apis';

// Exercise actual plugin connections and map bindings; substitute only GPU/worker adapters.
const adapterModule = (name: string) => 'data:text/javascript,' + encodeURIComponent(`
export function ${name}() { return { id: 'probe', slot: 'terrain', mount() {}, unmount() {},
  update(input) {
    if (globalThis.pluginFailUpdate) { globalThis.pluginFailUpdate = false; throw new Error('renderer failed'); }
    globalThis.pluginInputs.push(input);
  } }; }
`);

test('Terrain links cruise and the active NavLog flight only to Route Clearance and follows provider lifetime', async t => {
  const loader = registerHooks({ resolve(specifier, context, next) {
    return specifier === './map' && context.parentURL?.endsWith('/terrain/plugin.tsx')
      ? { url: adapterModule('createTerrainLayer'), shortCircuit: true } : next(specifier, context);
  } });
  t.after(() => loader.deregister());
  const updates: { altitude: number | null; profile?: ReturnType<typeof calculateFlightProfile> }[] = [];
  Object.assign(globalThis, { pluginInputs: updates });
  const registry = new PluginRegistry<WorkspacePluginApis>(), routes = createRoutesPlugin(), terrain = createTerrainPlugin();
  const routeConnection = registry.registration('routes', routes), terrainConnection = registry.registration('terrain', terrain);
  t.after(() => { routeConnection.deactivate(); terrainConnection.deactivate(); });
  t.after(() => Reflect.deleteProperty(globalThis, 'pluginInputs'));
  const setCruise = (cruiseAltitudeFt: number) => routes.input.set({ ...routes.input.require(),
    route: { ...routes.input.require().route, profile: { ...DEFAULT_ROUTE_PROFILE, cruiseAltitudeFt } } });
  routes.input.set({ route: { ...emptyRoutePlan(), profile: { ...DEFAULT_ROUTE_PROFILE, cruiseAltitudeFt: 11500 } },
    routePreview: undefined, focusNonce: 0, onCruiseAltitudeChange: setCruise, actions: { insert() {}, replace() {}, remove() {} } });
  terrain.input.set({ enabled: true, catalog: {} as CatalogReadSource, altitude: 4500, coverage: 'route',
    onToggle() {}, onAltitudeChange() {}, onCoverageChange() {} });
  terrainConnection.activate();
  const [binding] = await terrain.mapContribution.load();
  binding!.mount({} as MapContributionContext['map']);
  t.after(binding!.subscribeInputs!(() => binding!.update()));
  const altitude = () => updates.at(-1)!.altitude;
  assert.equal(altitude(), 4500);
  routeConnection.activate(); assert.equal(altitude(), 11500);
  const scope = new PluginScope(), api = registry.forScope(scope).get('routes')!;
  t.after(() => scope.dispose());
  api.setCruiseAltitude(12500); assert.equal(altitude(), 12500);
  const unchanged = routes.input.require();
  api.setCruiseAltitude(12500);
  assert.equal(routes.input.require(), unchanged, 'an unchanged linked altitude must not invoke a route edit');
  assert.equal(terrain.input.require().altitude, 4500, 'route edits do not overwrite independent terrain intent');
  terrain.input.set({ ...terrain.input.require(), coverage: 'viewport' }); assert.equal(altitude(), 4500);
  setCruise(13500); assert.equal(altitude(), 4500);
  terrain.input.set({ ...terrain.input.require(), coverage: 'route', altitude: null }); assert.equal(altitude(), null);
  terrain.input.set({ ...terrain.input.require(), altitude: 4500 }); assert.equal(altitude(), 13500);
  assert.throws(() => api.setCruiseAltitude(25000), /Invalid/);
  routeConnection.deactivate(); assert.equal(altitude(), 4500);
  assert.throws(() => api.setCruiseAltitude(11500), /no longer available/);
  routeConnection.activate(); assert.equal(altitude(), 13500);
  updates.length = 0;
  setCruise(14500); assert.equal(updates.length, 1, 'reconnection leaves one altitude subscription');
  const plan = { ...createRouteResolver([])('342548N1200000W 342548N1190000W'), profile: { ...DEFAULT_ROUTE_PROFILE,
    aircraft: { id: 'test', name: 'Test', cruiseTasKt: 120, climb: { cruise: { iasKt: 100, rateFpm: 500 } }, descent: { iasKt: 100, rateFpm: 500 } } } };
  routes.input.set({ ...routes.input.require(), route: plan, displayedRoutes: [plan] });
  const flight = calculateFlightProfile(plan);
  const displayed = () => updates.at(-1)!.profile;
  routes.flightProfile.publish(flight);
  assert.equal(displayed(), flight);
  const refreshed = { ...flight, legs: [...flight.legs] };
  routes.flightProfile.publish(refreshed);
  assert.equal(displayed(), refreshed, 'a wind refresh updates the comparison without a plan edit');
  terrain.input.set({ ...terrain.input.require(), coverage: 'viewport' }); assert.equal(displayed(), undefined);
  terrain.input.set({ ...terrain.input.require(), coverage: 'route', altitude: null }); assert.equal(displayed(), undefined);
  terrain.input.set({ ...terrain.input.require(), altitude: 4500 }); assert.equal(displayed(), refreshed);
  routes.input.set({ ...routes.input.require(), displayedRoutes: [{ ...plan }] });
  assert.equal(displayed(), undefined, 'a preview must not inherit the active flight');
  routes.input.set({ ...routes.input.require(), displayedRoutes: [plan] });
  assert.equal(displayed(), refreshed);
  const replacement = { ...createRouteResolver([])('350000N1200000W 350000N1190000W'), profile: plan.profile };
  routes.input.set({ ...routes.input.require(), route: replacement, displayedRoutes: [replacement] });
  assert.equal(displayed(), undefined, 'a new route cannot borrow the previous solution');
  routes.flightProfile.publish(calculateFlightProfile(replacement));
  assert.ok(displayed());
  routeConnection.deactivate(); assert.equal(displayed(), undefined);
});

test('Glide independently gates airport demand and observes Ownship through revocable core connections', async t => {
  const loader = registerHooks({ resolve(specifier, context, next) {
    if (specifier === './map' && context.parentURL?.endsWith('/glide/plugin.tsx')) {
      return { url: adapterModule('createGlideLayer'), shortCircuit: true };
    }
    return next(specifier, context);
  } });
  t.after(() => loader.deregister());
  const updates: GlideMapInput[] = [];
  Object.assign(globalThis, { pluginInputs: updates });
  const gps = createLayerStore<GpsSnapshot>({ state: 'tracking', fix: {
    coordinates: [-119.78, 34.43], accuracy: 5, timestamp: 1000, time: 1,
    track: null, speed: null, altitude: null, altitudeAccuracy: null, estimated: false,
  } });
  let leases = 0;
  const ownship = createOwnshipPlugin({ ...gps, acquire() { leases++; return () => { leases--; }; }, retry() {} });
  const glide = createGlidePlugin(), routes = createRoutesPlugin();
  const plan = { ...createRouteResolver([])('342548N1200000W 342548N1190000W'), profile: { ...DEFAULT_ROUTE_PROFILE,
    aircraft: { id: 'test', name: 'Test', cruiseTasKt: 120, climb: { cruise: { iasKt: 100, rateFpm: 500 } }, descent: { iasKt: 100, rateFpm: 500 } } } };
  routes.input.set({ route: plan, displayedRoutes: [plan], routePreview: undefined, focusNonce: 0, onCruiseAltitudeChange() {},
    actions: { insert() {}, replace() {}, remove() {} } });
  glide.input.set({ ...glide.preferences.select({ glideEnabled: true }), catalog: {} as CatalogReadSource, change() {} });
  const registry = new PluginRegistry<WorkspacePluginApis>();
  const registrations = { glide: registry.registration('glide', glide), ownship: registry.registration('ownship', ownship),
    routes: registry.registration('routes', routes) };
  t.after(() => {
    for (const registration of Object.values(registrations)) registration.deactivate();
    ownship.detach(); Reflect.deleteProperty(globalThis, 'pluginInputs');
  });
  const activateRoutes = () => { registrations.routes.activate(); routes.flightProfile.publish(calculateFlightProfile(routes.input.require().route)); };
  registrations.glide.activate();
  const [binding] = await glide.mapContribution.load();
  binding!.mount({} as MapContributionContext['map']);
  t.after(() => binding!.unmount());
  t.after(binding!.subscribeInputs!(() => binding!.update()));
  const latest = () => updates.at(-1)!;
  assert.deepEqual(latest().segments, []);
  assert.equal(latest().ownship, null);
  assert.equal(latest().altitude, null);
  assert.equal(latest().pointAltitude, 6500, 'manual planning is available without either provider');
  assert.equal(leases, 0, 'Glide can activate without Ownship and never acquires GPS');
  activateRoutes(); registrations.ownship.activate();
  assert.equal(latest().altitude, DEFAULT_ROUTE_PROFILE.cruiseAltitudeFt);
  assert.equal(leases, 0, 'passive provider discovery does not enable GPS');
  ownship.setEnabled(true); ownship.attach();
  assert.equal(leases, 1);
  assert.equal(latest().ownship, gps.getSnapshot().fix!.coordinates);
  assert.equal(latest().airportsEnabled, false, 'airport coverage defaults off even with a route');
  const arrivalSegments = latest().segments;
  assert.ok(arrivalSegments!.length, 'route input remains available for selected-site arrival distance');
  glide.input.set({ ...glide.input.require(), glideAirportsEnabled: true });
  assert.equal(latest().airportsEnabled, true);
  assert.deepEqual(latest().segments, arrivalSegments);
  glide.input.set({ ...glide.input.require(), glideAirportsEnabled: false });
  assert.equal(latest().airportsEnabled, false);
  assert.deepEqual(latest().segments, arrivalSegments);
  assert.equal(latest().ownship, gps.getSnapshot().fix!.coordinates);
  const count = updates.length;
  routes.input.set({ ...routes.input.require(), displayedRoutes: [{ ...plan, approachExtensions: [[[-121, 34], [-120, 34]]] }] });
  assert.equal(updates.length, count + 1, 'route edits update arrival distance while airport coverage is off');
  assert.notDeepEqual(latest().segments, arrivalSegments);
  assert.equal(latest().airportsEnabled, false);
  glide.input.set({ ...glide.input.require(), glideAirportsEnabled: true });
  const segments = latest().segments;
  assert.ok(segments!.length);
  registrations.ownship.deactivate();
  assert.equal(latest().ownship, null);
  assert.equal(latest().segments, segments, 'removing Ownship preserves airport demand');
  registrations.ownship.activate();
  assert.equal(latest().ownship, gps.getSnapshot().fix!.coordinates);
  registrations.routes.deactivate();
  assert.deepEqual(latest().segments, []);
  assert.equal(latest().ownship, gps.getSnapshot().fix!.coordinates, 'removing Routes preserves the independent position');
  assert.equal(latest().altitude, null, 'a position without GPS height cannot use the manual altitude');
  registrations.glide.deactivate();
  assert.equal(leases, 1, 'removing Glide does not stop Ownship GPS');
  updates.length = 0;
  gps.publish({ ...gps.getSnapshot(), fix: { ...gps.getSnapshot().fix!, coordinates: [-119.77, 34.43], timestamp: 2000, time: 2 } });
  assert.equal(updates.length, 0, 'the revoked connection cannot deliver late positions');
  registrations.glide.activate(); updates.length = 0;
  gps.publish({ ...gps.getSnapshot(), fix: { ...gps.getSnapshot().fix!, coordinates: [-119.76, 34.43], timestamp: 3000, time: 3 } });
  assert.equal(updates.length, 1, 'reconnection leaves exactly one active position subscription');
  gps.publish({ ...gps.getSnapshot(), state: 'stale' });
  assert.equal(latest().ownship, null, 'stale GPS clears the optional ring');

  const cruise = (cruiseAltitudeFt: number) => {
    routes.input.set({ ...routes.input.require(), route: { ...plan, profile: { ...plan.profile, cruiseAltitudeFt } } });
    routes.flightProfile.publish(calculateFlightProfile(routes.input.require().route));
  };
  cruise(9500); activateRoutes();
  assert.equal(latest().altitude, 9500);
  const fix = { ...gps.getSnapshot().fix!, coordinates: [-119.78, 34.43] as [number, number], altitude: 1000, altitudeAccuracy: 10 };
  gps.publish({ state: 'tracking', fix });
  registrations.ownship.deactivate();
  await import('egm96-universal'); await setImmediate();
  assert.equal(latest().ownship, null, 'late geoid loading cannot restore a revoked GPS connection');
  assert.equal(latest().altitude, 9500);
  registrations.ownship.activate();
  // EGM96 15-minute grid at 34.43 N, 119.78 W: N = -35.239328 m.
  assert.ok(Math.abs(latest().altitude! - (1000 + 35.239328) / .3048) < .001, 'GPS height is converted from ellipsoid meters to MSL feet');
  const initial = latest().altitude!;
  updates.length = 0;
  gps.publish({ state: 'tracking', fix: { ...fix, altitude: 1100 } });
  assert.equal(updates.length, 1, 'a stationary climb publishes one coherent position/altitude snapshot');
  assert.ok(Math.abs(latest().altitude! - initial - 100 / .3048) < .001);
  glide.input.set({ ...glide.input.require(), glideAltitude: 8500 });
  const liveAltitude = latest().altitude;
  assert.equal(latest().pointAltitude, 8500);
  cruise(11500); assert.equal(latest().altitude, liveAltitude, 'GPS takes priority over route edits');
  for (const unusable of [{ altitude: null }, { altitudeAccuracy: null }, { altitudeAccuracy: 101 }, { accuracy: 101 }, { altitude: 1e9 }]) {
    gps.publish({ state: 'tracking', fix: { ...fix, ...unusable } });
    assert.equal(latest().altitude, 11500, 'missing or unreliable GPS height falls back to the solved route profile');
  }
  gps.publish({ state: 'tracking', fix });
  registrations.routes.deactivate(); assert.equal(latest().altitude, initial, 'GPS works without Routes');
  gps.publish({ state: 'stale', fix });
  assert.equal(latest().altitude, null);
  assert.equal(latest().pointAltitude, 8500, 'manual intent survives all source changes');
  activateRoutes(); assert.equal(latest().altitude, 11500);
  ownship.setEnabled(false); assert.equal(latest().ownship, null);
  ownship.setEnabled(true); gps.publish({ state: 'tracking', fix });
  assert.equal(latest().altitude, initial);
  gps.publish({ source: 'xplane', state: 'tracking', fix: { ...fix, altitude: null, altitudeAccuracy: null, simulatedMslMeters: 1066.8 } });
  assert.equal(Math.round(latest().altitude!), 3500, 'XGPS altitude is already MSL');
  gps.publish({ ...gps.getSnapshot(), state: 'stale' });
  assert.equal(latest().altitude, 11500, 'expired simulator height gives way to the flight profile');
});

test('terrain and obstructions discover late routes, follow previews, clear on unload and recover without duplicate listeners', async t => {
  const loader = registerHooks({ resolve(specifier, context, next) {
    if (specifier === './map' && context.parentURL?.endsWith('/terrain/plugin.tsx')) {
      return { url: adapterModule('createTerrainLayer'), shortCircuit: true };
    }
    if (specifier === './map' && context.parentURL?.endsWith('/obstructions/plugin.tsx')) {
      return { url: adapterModule('createObstructionLayer'), shortCircuit: true };
    }
    return next(specifier, context);
  } });
  t.after(() => loader.deregister());
  const updates: Array<{ routes: readonly RoutePlan[] }> = [];
  Object.assign(globalThis, { pluginInputs: updates });
  t.after(() => Reflect.deleteProperty(globalThis, 'pluginInputs'));
  const registry = new PluginRegistry<WorkspacePluginApis>();
  const routes = createRoutesPlugin(), terrain = createTerrainPlugin(), obstructions = createObstructionsPlugin();
  const registrations = {
    routes: registry.registration('routes', routes), terrain: registry.registration('terrain', terrain),
    obstructions: registry.registration('obstructions', obstructions),
  };
  const plan = emptyRoutePlan(), preview = emptyRoutePlan();
  const displayedRoutes = [plan, preview];
  routes.input.set({ route: plan, routePreview: undefined, displayedRoutes, focusNonce: 0, onCruiseAltitudeChange() {},
    actions: { insert() {}, replace() {}, remove() {} },
  });
  terrain.input.set({ enabled: true, catalog: {} as CatalogReadSource, altitude: null, coverage: 'route',
    onToggle() {}, onAltitudeChange() {}, onCoverageChange() {},
  });
  obstructions.input.set({ enabled: true, onToggle() {} });
  registrations.terrain.activate(); registrations.obstructions.activate();
  const context = {} as MapContributionContext;
  const bindings = [...await terrain.mapContribution.load(), ...await obstructions.mapContribution.load()];
  for (const binding of bindings) {
    binding.mount(context.map);
    t.after(binding.subscribeInputs!(() => binding.update()));
  }
  assert.equal(updates.length, 2);
  assert.ok(updates.every(input => input.routes.length === 0));
  updates.length = 0;
  registrations.routes.activate();
  assert.equal(updates.length, 2);
  assert.ok(updates.every(input => input.routes === displayedRoutes));
  updates.length = 0;
  routes.input.set({ ...routes.input.require(), focusNonce: 1 });
  assert.equal(updates.length, 0, 'camera commands do not redraw terrain or obstructions');
  terrain.input.set({ ...terrain.input.require(), onToggle() {} });
  obstructions.input.set({ ...obstructions.input.require(), onToggle() {} });
  assert.equal(updates.length, 0, 'changing UI callbacks does not redraw terrain or obstructions');
  for (let cycle = 0; cycle < 4; cycle++) {
    registrations.routes.deactivate();
    assert.equal(updates.length, 2);
    assert.ok(updates.every(input => input.routes.length === 0));
    updates.length = 0;
    registrations.routes.activate();
    assert.equal(updates.length, 2);
    assert.ok(updates.every(input => input.routes === displayedRoutes));
    updates.length = 0;
  }
  registrations.terrain.deactivate(); registrations.obstructions.deactivate();
  updates.length = 0;
  routes.input.set({ ...routes.input.require(), displayedRoutes: [preview] });
  assert.equal(updates.length, 0, 'disabled consumers no longer observe route changes');
  registrations.terrain.activate(); registrations.obstructions.activate();
  assert.equal(updates.length, 2);
  assert.ok(updates.every(input => input.routes === routes.input.require().displayedRoutes));
  registrations.routes.deactivate(); registrations.terrain.deactivate(); registrations.obstructions.deactivate();
});

test('a retained route editing command cannot act after renderer detach, including after remount', async t => {
  const loader = registerHooks({ resolve(specifier, context, next) {
    if (specifier === './layer' && context.parentURL?.endsWith('/routes/map-contribution.ts')) {
      return { url: adapterModule('createRouteLayer'), shortCircuit: true };
    }
    return next(specifier, context);
  } });
  t.after(() => loader.deregister());
  const updates: unknown[] = [];
  Object.assign(globalThis, { pluginInputs: updates });
  t.after(() => Reflect.deleteProperty(globalThis, 'pluginInputs'));
  const routes = createRoutesPlugin(), route = emptyRoutePlan();
  routes.input.set({ route, routePreview: undefined, focusNonce: 0, onCruiseAltitudeChange() {},
    actions: { insert() {}, replace() {}, remove() {} },
  });
  let detach = () => {};
  const failures: unknown[] = [];
  const context: MapContributionContext = {
    map: {} as MapContributionContext['map'], signal: new AbortController().signal, preserveView: true,
    interactiveLayerIds: () => [], occupiedRects: () => [], targetBearing: () => 0,
    reportError(error) { throw error; }, run(_id, action) {
      try { action(); } catch (error) { failures.push(error); detach(); }
    },
  };
  const [adapter] = await routes.mapContribution.load(context);
  detach = () => adapter!.unmount();
  adapter!.mount({} as MapContributionContext['map']);
  const old = routes.editing.getSnapshot()!;
  old({ route });
  adapter!.unmount();
  assert.equal(routes.editing.getSnapshot(), undefined);
  assert.throws(() => old({ route }), /no longer available/);
  adapter!.mount({} as MapContributionContext['map']);
  const count = updates.length;
  assert.throws(() => old({ route }), /no longer available/);
  assert.equal(updates.length, count);
  routes.editing.getSnapshot()!({ route });
  assert.equal(updates.length, count + 1);
  Object.assign(globalThis, { pluginFailUpdate: true });
  assert.doesNotThrow(() => routes.editing.getSnapshot()!({ route }), 'handled renderer failure must not become a second command error');
  assert.equal(failures.length, 1);
  assert.equal(routes.editing.getSnapshot(), undefined);
  Reflect.deleteProperty(globalThis, 'pluginFailUpdate');
  adapter!.unmount();
});

test('public route edits follow current inputs and are revoked when their provider is unloaded', () => {
  const routes = createRoutesPlugin();
  const registry = new PluginRegistry<WorkspacePluginApis>();
  const registration = registry.registration('routes', routes);
  const edits: string[] = [];
  const input = { route: emptyRoutePlan(), routePreview: undefined, focusNonce: 0, onCruiseAltitudeChange() {},
    actions: { insert() {}, replace() {}, remove: (id: string) => edits.push(id) } };
  routes.input.set(input);
  registration.activate();
  const scope = new PluginScope();
  const bridge = registry.forScope(scope);
  try {
    const old = bridge.get('routes')!;
    old.actions.remove('first');
    routes.input.set({ ...input, actions: { ...input.actions, remove: id => edits.push(`new:${id}`) } });
    old.actions.remove('second');
    registration.deactivate();
    assert.throws(() => old.actions.remove('stale'), /no longer available/);
    registration.activate();
    assert.throws(() => old.actions.remove('stale'), /no longer available/);
    bridge.get('routes')!.actions.remove('third');
    assert.deepEqual(edits, ['first', 'new:second', 'new:third']);
  } finally { scope.dispose(); registration.deactivate(); }
});

test('NavData receives only committed and selected preview fixes through the Routes bridge', async t => {
  const { createNavDataPlugin } = await import('../src/layers/navdata/plugin');
  const { createRouteRemovalResolver } = await import('./helpers/route-removal');
  const loader = registerHooks({ resolve(specifier, context, next) {
    if (specifier === './map' && context.parentURL?.endsWith('/navdata/plugin.tsx')) {
      const url = adapterModule('createNavigationLayer') + encodeURIComponent(
        'export const createWaypointInspectionLayer = createNavigationLayer, createSelectionMarkerLayer = createNavigationLayer;');
      return { url, shortCircuit: true };
    }
    return next(specifier, context);
  } });
  t.after(() => loader.deregister());
  const updates: { data: object; priorityFixes: { id: string }[] }[] = [];
  Object.assign(globalThis, { pluginInputs: updates });
  const registry = new PluginRegistry<WorkspacePluginApis>();
  const navdata = createNavDataPlugin(), routes = createRoutesPlugin();
  const nav = registry.registration('navdata', navdata), route = registry.registration('routes', routes);
  t.after(() => { route.deactivate(); nav.deactivate(); Reflect.deleteProperty(globalThis, 'pluginInputs'); });
  const resolve = createRouteRemovalResolver(), plan = resolve('KSBA ENTRY KSMX');
  const selectedFix = resolve('TAILS').waypoints[0]!.feature;
  navdata.input.set({ ...navdata.preferences.select({}), catalog: {} as CatalogReadSource,
    data: {}, navigationData: {}, loadState: {}, airways: undefined, identification: undefined, selectedFix,
    inspectedCoordinate: undefined, focusedFeature: undefined, onVisibilityChange() {}, onFixDisplayChange() {} });
  routes.input.set({ route: plan, focusNonce: 0, onCruiseAltitudeChange() {}, actions: { insert() {}, replace() {}, remove() {} },
    routePreview: { inset: { right: 0, bottom: 0 }, selectedKey: 'b',
      routes: [{ key: 'a', plan: resolve('AFTER') }, { key: 'b', plan: resolve('MID') }] } });
  nav.activate();
  const [binding] = await navdata.mapContribution.load();
  binding!.mount({} as MapContributionContext['map']);
  t.after(binding!.subscribeInputs!(() => binding!.update()));
  const ids = () => updates.at(-1)!.priorityFixes.map(f => f.id);
  assert.deepEqual(ids(), ['fix:TAILS']);
  for (let i = 0; i < 2; ++i) {
    route.activate();
    assert.deepEqual(ids(), ['fix:TAILS', 'fix:ENTRY', 'fix:MID']);
    assert.deepEqual(updates.at(-1)!.data, {}, 'route data never becomes background data');
    route.deactivate();
    assert.deepEqual(ids(), ['fix:TAILS']);
  }
  const count = updates.length;
  routes.input.set({ ...routes.input.require(), routePreview: undefined });
  assert.equal(updates.length, count, 'unloaded provider has no listeners');
  route.activate();
  assert.deepEqual(ids(), ['fix:TAILS', 'fix:ENTRY']);
});
