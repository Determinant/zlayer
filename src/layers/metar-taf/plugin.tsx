import type { MetarApi } from './public';
import type { NavDataApi } from '../navdata/public';
import type { PluginExports } from '../../core/layers/bridge';
import { createLayerStore, createLayerInput, selectLayerStore, combineLayerStores } from '../../core/layers/store';
import { pluginStorage } from './storage';
import { metarPreferences } from './preferences';
import type { FeatureCollectionResponse } from '@zlayer/contracts';
import { createMetarLayer } from './metar/layer';
import { WeatherControls } from './controls';
import { FlightCategoryLegend } from './metar/legend';
import type { LayerPlugin } from '../../core/layers/plugin';
import { useLayerSnapshot } from '../../core/layers/use-snapshot';
import { bindMapLayer } from '../../core/map/contribution';

export function createMetarPlugin() {
  const layer = createMetarLayer();
  const input = createLayerInput<{ enabled: boolean; onToggle(): void }>();
  const empty = { data: undefined as FeatureCollectionResponse | undefined, visible: false };
  const airports = createLayerStore(empty);
  const mapInput = combineLayerStores(input, airports, (state, airports) => ({
    enabled: state?.enabled ?? false, airports: airports.data, airportsVisible: airports.visible,
  }));
  const controlsInput = selectLayerStore(input, state => state && ({ enabled: state.enabled, onToggle: state.onToggle }));
  const legendInput = selectLayerStore(input, state => state?.enabled);
  const weatherStatus = selectLayerStore(layer, snapshot => ({ status: snapshot.state.status, observedAt: snapshot.state.observedAt, weatherAirportCount: snapshot.weatherAirportCount }));
  const legendStatus = selectLayerStore(layer, snapshot => ({ observedAt: snapshot.state.observedAt, weatherAirportCount: snapshot.weatherAirportCount }));
  function Controls() {
    const state = useLayerSnapshot(controlsInput), snapshot = useLayerSnapshot(weatherStatus);
    return state ? <WeatherControls {...state} {...snapshot} /> : null;
  }
  function Legend() {
    const enabled = useLayerSnapshot(legendInput), snapshot = useLayerSnapshot(legendStatus);
    return enabled && snapshot.weatherAirportCount > 0 ? <FlightCategoryLegend observedAt={snapshot.observedAt} /> : null;
  }
  return {
    publicApi: scope => ({ reports: scope.store(layer) }),
    connect(bridge) {
      bridge.bindStore('navdata', api => api.airports, airports, empty);
    },
    storage: pluginStorage, preferences: metarPreferences,
    ...layer, input,
    controls: [{ id: 'metar', section: { id: 'awc-weather', title: 'AWC Weather' }, Component: Controls }], overlays: [{ id: 'flight-categories', Component: Legend }],
    mapContribution: { id: 'metar', async load() {
      return [bindMapLayer(layer.map, mapInput)];
    } },
  } satisfies LayerPlugin & PluginExports<MetarApi, { navdata: NavDataApi }> & {
    input: typeof input;
  };
}
