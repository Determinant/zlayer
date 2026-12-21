import { createRulerLayer } from './layer';
import { RulerTool } from './controls';
import type { RulerApi } from './public';
import type { RoutesApi } from '../routes/public';
import type { WeatherAwcApi } from '../weather-awc/public';
import type { PluginExports } from '../../core/layers/bridge';
import { createLayerInput, createLayerStore } from '../../core/layers/store';
import type { LayerPlugin } from '../../core/layers/plugin';
import { useLayerSnapshot } from '../../core/layers/use-snapshot';

export function createRulerPlugin() {
  const layer = createRulerLayer();
  const input = createLayerInput<{ revision: string }>();
  const routes = createLayerStore<RoutesApi | undefined>(undefined);
  const weather = createLayerStore<WeatherAwcApi | undefined>(undefined);
  function Overlay() {
    const state = useLayerSnapshot(input);
    const plan = useLayerSnapshot(routes), winds = useLayerSnapshot(weather);
    return state ? <RulerTool layer={layer} revision={state.revision} routes={plan} weather={winds} /> : null;
  }
  return {
    publicApi: scope => ({ active: scope.store(layer.active) }),
    connect(bridge) {
      bridge.watch('routes', (api, connection) => {
        connection.add(() => routes.publish(undefined));
        routes.publish(api);
      });
      bridge.watch('weather-awc', (api, connection) => {
        connection.add(() => weather.publish(undefined));
        weather.publish(api);
      });
    },
    ...layer, input,
    overlays: [{ id: 'ruler', Component: Overlay }],
    mapContribution: { id: 'ruler', async load(context) {
      const { createRulerMapLayer } = await import('./map');
      return [createRulerMapLayer(layer, context.occupiedRects, context.observeOccupiedRects)];
    } },
    dispose: layer.close,
  } satisfies LayerPlugin & PluginExports<RulerApi, { routes: RoutesApi; 'weather-awc': WeatherAwcApi }> & { input: typeof input };
}
