import { pluginStorage } from './storage';
import { DEFAULT_ROUTE_PROFILE, emptyRoutePlan, profileAltitudeValid, type FlightProfile, type RoutePlan } from '@zlayer/domain';
import { createLayerStore, createLayerInput, selectLayerStore } from '../../core/layers/store';
import type { RoutesApi, RouteMapEditing, RouteEditingActions } from './public';
import type { PluginExports } from '../../core/layers/bridge';
import type { RouteMapPreview } from './map-preview';
import type { LayerPlugin } from '../../core/layers/plugin';
import type { TerrainApi } from '../terrain/public';
import type { WeatherAwcApi } from '../weather-awc/public';
import type { NotamsApi } from '../notams/public';
import type { PointGeometry } from '@zlayer/contracts';
import { bindMapLayer } from '../../core/map/contribution';

export type RoutePluginInput = {
  displayedRoutes?: readonly RoutePlan[];
  route: RoutePlan; routePreview: RouteMapPreview | undefined; focusNonce: number;
  actions: RouteEditingActions;
  onCruiseAltitudeChange(value: number): void;
};
export type RouteEditingStore = ReturnType<typeof createLayerStore<RouteMapEditing | undefined>>;

export function createRoutesPlugin() {
  const input = createLayerInput<RoutePluginInput>();
  const editing = createLayerStore<RouteMapEditing | undefined>(undefined);
  const terrain = createLayerStore<TerrainApi | undefined>(undefined);
  const weather = createLayerStore<WeatherAwcApi | undefined>(undefined);
  const notams = createLayerStore<NotamsApi | undefined>(undefined);
  const profileFocus = createLayerStore<PointGeometry['coordinates'] | undefined>(undefined);
  const flightProfile = createLayerStore<FlightProfile | undefined>(undefined);
  const empty = emptyRoutePlan(), noRoutes: readonly RoutePlan[] = [];
  const plan = selectLayerStore(input, state => state?.route ?? empty);
  const preview = selectLayerStore(input, state => state?.routePreview);
  const displayedRoutes = selectLayerStore(input, state => state?.displayedRoutes ?? noRoutes);
  return {
    publicApi(scope) {
      return { plan: scope.store(plan), flightProfile: scope.store(flightProfile), preview: scope.store(preview),
        setCruiseAltitude: scope.command((value: number) => {
          if (!profileAltitudeValid(value)) throw new Error('Invalid route cruise altitude');
          const state = input.require();
          if (value !== (state.route.profile ?? DEFAULT_ROUTE_PROFILE).cruiseAltitudeFt) state.onCruiseAltitudeChange(value);
        }),
        displayedRoutes: scope.store(displayedRoutes), editing: scope.store(editing),
        actions: {
          insert: scope.command((id, feature) => input.require().actions.insert(id, feature)),
          replace: scope.command((id, feature) => input.require().actions.replace(id, feature)),
          remove: scope.command(id => input.require().actions.remove(id)),
        } };
    },
    connect(bridge, scope) {
      scope.add(() => profileFocus.publish(undefined));
      bridge.watch('terrain', (api, connection) => {
        terrain.publish(api);
        connection.add(() => terrain.publish(undefined));
      });
      scope.add(() => terrain.publish(undefined));
      bridge.watch('weather-awc', (api, connection) => {
        weather.publish(api);
        connection.add(() => weather.publish(undefined));
      });
      scope.add(() => weather.publish(undefined));
      bridge.watch('notams', (api, connection) => {
        notams.publish(api);
        connection.add(() => notams.publish(undefined));
      });
      scope.add(() => notams.publish(undefined));
    },
    terrain, weather, notams, editing, profileFocus, flightProfile, definition: { id: 'routes', title: 'Routes' }, input, storage: pluginStorage,
    mapContribution: { id: 'routes', async load(context) {
      // Preserve only requests that predate activation. Actions during the import
      // still need to change the map view once the renderer can attach.
      const { focusNonce, routePreview } = input.require();
      const { createRouteContribution } = await import('./map-contribution');
      const { createProfileMarkerLayer } = await import('./profile-marker');
      return [createRouteContribution(input, editing, context, { focusNonce, routePreview }),
        bindMapLayer(createProfileMarkerLayer(), profileFocus)];
    } },
  } satisfies LayerPlugin & PluginExports<RoutesApi, { terrain: TerrainApi; 'weather-awc': WeatherAwcApi; notams: NotamsApi }> & {
    input: typeof input; editing: RouteEditingStore; terrain: typeof terrain; weather: typeof weather; notams: typeof notams; profileFocus: typeof profileFocus; flightProfile: typeof flightProfile };
}
