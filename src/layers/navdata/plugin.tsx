import type { NavDataApi } from './public';
import type { PluginExports } from '../../core/layers/bridge';
import { pluginStorage } from './storage';
import { navDataPreferences } from './preferences';
import type { AirwayDataResponse, GeoPointFeature, NavigationData } from '@zlayer/contracts';
import type { RoutesApi } from '../routes/public';
import type { NavaidIdentification } from './identification/identification-layer';
import { NavigationControls, type NavigationControlsInput } from './controls';
import { combineLayerStores, createLayerInput, createLayerStore, selectLayerStore } from '../../core/layers/store';
import type { LayerPlugin } from '../../core/layers/plugin';
import { useLayerSnapshot } from '../../core/layers/use-snapshot';
import { bindMapLayer } from '../../core/map/contribution';

export function createNavDataPlugin() {
  const input = createLayerInput<NavigationControlsInput & {
    data: NavigationData; airways: AirwayDataResponse | undefined; selectedFix: GeoPointFeature | undefined;
    identification: NavaidIdentification | undefined; inspectedCoordinate: GeoPointFeature | undefined;
    focusedFeature: GeoPointFeature | undefined;
  }>();
  const controlsInput = selectLayerStore(input, state => state && ({ catalog: state.catalog, visibility: state.visibility,
    fixDisplay: state.fixDisplay, navigationData: state.navigationData, loadState: state.loadState, globalAirports: state.globalAirports,
    onFixDisplayChange: state.onFixDisplayChange, onVisibilityChange: state.onVisibilityChange }));
  function Controls() {
    const state = useLayerSnapshot(controlsInput);
    return state ? <NavigationControls {...state} /> : null;
  }
  const airports = selectLayerStore(input, state => ({ data: state?.data.airports, visible: state?.visibility.airports ?? false }));
  const noFixes: readonly GeoPointFeature[] = [];
  const routeFixes = createLayerStore(noFixes);
  const priority = combineLayerStores(input.select(state => state.selectedFix), routeFixes,
    (selected, fixes) => selected ? [selected, ...fixes] : fixes);
  const background = input.select(({ data, visibility, fixDisplay, airways }) => ({ data, visibility, fixDisplay, airways }));
  const mapInput = combineLayerStores(background, priority, (state, priorityFixes) => ({ ...state, priorityFixes }));
  return {
    publicApi: scope => ({ airports: scope.store(airports) }),
    connect(bridge) {
      bridge.bindStore('routes', api => combineLayerStores(api.plan, api.preview, (plan, preview) => {
        const selected = preview?.routes.find(route => route.key === preview.selectedKey)?.plan;
        return [...plan.waypoints, ...selected?.waypoints ?? []]
          .filter(point => point.layer === 'fixes').map(point => point.feature);
      }), routeFixes, noFixes);
    },
    storage: pluginStorage, preferences: navDataPreferences,
    definition: { id: 'navdata', title: 'NavData' }, input,
    controls: [{ id: 'navdata', Component: Controls }],
    mapContribution: { id: 'navdata', async load() {
      const [{ createNavigationLayer, createWaypointInspectionLayer, createSelectionMarkerLayer }, { createNavaidIdentificationLayer }] =
        await Promise.all([import('./map'), import('./identification/identification-layer')]);
      return [bindMapLayer(createNavigationLayer(), mapInput),
        bindMapLayer(createWaypointInspectionLayer(), input.select(state => state.inspectedCoordinate)),
        bindMapLayer(createSelectionMarkerLayer(), input.select(state => state.focusedFeature)),
        bindMapLayer(createNavaidIdentificationLayer(), input.select(state => state.identification))];
    } },
  } satisfies LayerPlugin & PluginExports<NavDataApi, { routes: RoutesApi }> & { input: typeof input };
}
