import type { TerrainApi } from './public';
import type { RoutesApi } from '../routes/public';
import type { PluginExports } from '../../core/layers/bridge';
import { pluginStorage } from './storage';
import { terrainPreferences } from './preferences';
import { DEFAULT_ROUTE_PROFILE, routeFlightSequence, type FlightProfile, type RoutePlan } from '@zlayer/domain';
import type { CatalogReadSource } from '../../workspace/read-context';
import { createLayerInput, selectLayerStore, combineLayerStores, createLayerStore } from '../../core/layers/store';
import type { LayerPlugin } from '../../core/layers/plugin';
import { useLayerSnapshot } from '../../core/layers/use-snapshot';
import { ToolPanel } from '../../core/ui/tool-panel';
import { bindMapLayer } from '../../core/map/contribution';
import { TerrainControls, TerrainLegend } from './controls';
import { terrainSources, terrainSourceKey } from './sources';
import type { createTerrainProfileClient } from './profile-client';
import type { TerrainCoverage, TerrainStatus } from './types';

export type TerrainPluginInput = {
  enabled: boolean; catalog: CatalogReadSource;
  altitude: number | null; coverage: TerrainCoverage;
  onToggle(): void; onAltitudeChange(value: number | null): void; onCoverageChange(value: TerrainCoverage): void;
};

function displayedProfile(plan: RoutePlan, routes: readonly RoutePlan[], profile: FlightProfile | undefined) {
  // Recommendation and procedure previews don't own the active flight. A route
  // edit and its new NavLog solution can also reach the bridge in either order.
  if (routes.length !== 1 || routes[0] !== plan || !plan.profile?.aircraft || !profile?.legs.length) return;
  const points = routeFlightSequence(plan);
  return points.length === profile.points.length && points.every((point, i) => profile.points[i]!.point === point)
    ? profile : undefined;
}

export function createTerrainPlugin() {
  const input = createLayerInput<TerrainPluginInput>();
  const noRoutes: readonly RoutePlan[] = [];
  const routeState = createLayerStore<{ routes: readonly RoutePlan[]; cruise?: number; profile?: FlightProfile | undefined }>({ routes: noRoutes });
  let setRouteCruise: RoutesApi['setCruiseAltitude'] | undefined;
  const changeAltitude = (value: number | null) => {
    const state = input.require();
    if (state.coverage === 'route' && state.altitude !== null && value !== null && setRouteCruise) setRouteCruise(value);
    else state.onAltitudeChange(value);
  };
  const effectiveInput = combineLayerStores(input, routeState, (state, { routes, cruise, profile }) => state && ({ ...state, routes,
    routeCruise: state.coverage === 'route' && cruise !== undefined,
    profile: state.coverage === 'route' && state.altitude !== null ? profile : undefined,
    altitude: state.coverage === 'route' && state.altitude !== null && cruise !== undefined ? cruise : state.altitude,
    onAltitudeChange: changeAltitude,
  }));
  const mapInput = selectLayerStore(effectiveInput, state => ({
    enabled: state!.enabled, routes: state!.routes, catalog: state!.catalog, altitude: state!.altitude, coverage: state!.coverage, profile: state!.profile,
  }));
  const status = createLayerStore<TerrainStatus>({ state: 'idle', interval: 1000 });
  const base = globalThis.location?.href ?? 'http://localhost/';
  const profileSource = selectLayerStore(input, state => terrainSourceKey(terrainSources(state?.catalog), base));
  const controlsInput = selectLayerStore(input, state => state && ({ enabled: state.enabled, coverage: state.coverage,
    onToggle: state.onToggle, onCoverageChange: state.onCoverageChange }));
  const panelInput = selectLayerStore(effectiveInput, state => state && ({ enabled: state.enabled, altitude: state.altitude, routeCruise: state.routeCruise,
    profiled: !!state.profile, profileGaps: state.profile?.legs.some(leg => leg.endNm > leg.startNm && !leg.path.length) ?? false,
    coverage: state.coverage, onToggle: state.onToggle, onAltitudeChange: state.onAltitudeChange, onCoverageChange: state.onCoverageChange }));
  function Controls() {
    const state = useLayerSnapshot(controlsInput), current = useLayerSnapshot(status);
    return state ? <TerrainControls {...state} status={current} /> : null;
  }
  function Panel() {
    const state = useLayerSnapshot(panelInput), current = useLayerSnapshot(status);
    return state ? <ToolPanel className="map-edge-terrain" icon={<><path d="m2 20 7-14 5 9 3-5 5 10ZM6 12l3 2 3-2" /></>}>
      <TerrainLegend {...state} status={current} />
    </ToolPanel> : null;
  }
  return {
    publicApi(scope) {
      let client: ReturnType<typeof createTerrainProfileClient> | undefined;
      scope.add(() => client?.dispose());
      return { status: scope.store(status), profileSource: scope.store(profileSource),
        sampleProfile: scope.command(async (query, signal) => {
          const combined = AbortSignal.any([signal, scope.signal]);
          const { createTerrainProfileClient } = await import('./profile-client');
          combined.throwIfAborted();
          client ??= createTerrainProfileClient();
          const sources = terrainSources(input.require().catalog), sourceKey = terrainSourceKey(sources, base);
          const result = await client.sample({ ...query, sources, sourceKey, base,
            tileUrl: import.meta.env?.VITE_ZLAYERS_TERRAIN_TILE_URL?.trim() || 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png' }, combined);
          if (profileSource.getSnapshot() !== sourceKey) throw new Error('Terrain source changed');
          return result;
        }),
      };
    },
    connect(bridge) {
      bridge.watch('routes', (api, connection) => {
        setRouteCruise = api?.setCruiseAltitude;
        connection.add(() => { setRouteCruise = undefined; routeState.publish({ routes: noRoutes }); });
        if (api) {
          const displayed = combineLayerStores(api.plan, api.displayedRoutes, (plan, routes) => ({ plan, routes }));
          connection.observe(combineLayerStores(displayed, api.flightProfile, ({ plan, routes }, profile) => ({
            routes, cruise: (plan.profile ?? DEFAULT_ROUTE_PROFILE).cruiseAltitudeFt,
            profile: displayedProfile(plan, routes, profile),
          })), routeState.publish);
        }
      });
    },
    storage: pluginStorage, preferences: terrainPreferences,
    definition: { id: 'terrain', title: 'Terrain' }, input, status,
    controls: [{ id: 'terrain', Component: Controls }],
    panels: [{ id: 'terrain', title: 'terrain toolbox', Component: Panel }],
    mapContribution: { id: 'terrain', async load() {
      const { createTerrainLayer } = await import('./map');
      return [bindMapLayer(createTerrainLayer(status.publish), mapInput)];
    } },
  } satisfies LayerPlugin & PluginExports<TerrainApi, { routes: RoutesApi }> & { input: typeof input; status: typeof status };
}
