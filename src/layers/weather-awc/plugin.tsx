import { PirepClient } from './pireps/client';
import { PirepDetails } from './pireps/controls';
import { GlobalPressureClient } from './progs/pressure-client';
import { ProgsCoverageClient } from './progs/coverage-client';
import type { LayerPlugin } from '../../core/layers/plugin';
import type { PluginExports } from '../../core/layers/bridge';
import { createLayerInput, selectLayerStore } from '../../core/layers/store';
import { useLayerSnapshot } from '../../core/layers/use-snapshot';
import { GridClient } from './grids/client';
import { AdvisoryClient } from './client';
import { RadarClient } from './radar/client';
import { RadarMotionClient } from './radar/motion-client';
import { ProgsClient } from './progs/client';
import { createWeatherController, type WeatherAwcInput } from './controller';
import { WeatherControls, WeatherDetails, WeatherToolbox } from './controls';
import { weatherAwcPreferences } from './preferences';
import { pluginStorage } from './storage';
import type { WeatherAwcApi } from './public';
import { createRouteWindClient } from './grids/route-wind-client';
import { routeDepartureTime } from './clock';

export function createWeatherAwcPlugin() {
  const endpoint = import.meta.env?.VITE_ZLAYERS_AWC_FEED_URL?.trim();
  // These URLs identify saved products. infoRequestUrl maps them to /info-server at fetch time.
  const origin = typeof location === 'undefined' ? 'http://localhost' : location.origin;
  const client = new AdvisoryClient(new URL(endpoint || '/api/weather/advisories/', origin).href.replace(/\/?$/, '/'), !endpoint);
  const gridEndpoint = import.meta.env?.VITE_ZLAYERS_AWC_GRID_URL?.trim();
  const progsEndpoint = import.meta.env?.VITE_ZLAYERS_PROGS_FEED_URL?.trim();
  const radarEndpoint = import.meta.env?.VITE_ZLAYERS_RADAR_FEED_URL?.trim();
  const grids = new GridClient(new URL(gridEndpoint || '/api/weather/grids/', origin).href.replace(/\/?$/, '/'), !gridEndpoint);
  const controller = createWeatherController({ advisories: client,
    pireps: new PirepClient(new URL('/api/weather/pireps.json', origin).href),
    grids,
    pressure: new GlobalPressureClient(new URL(progsEndpoint || '/api/weather/progs/', origin).href.replace(/\/?$/, '/')),
    coverage: new ProgsCoverageClient(new URL(progsEndpoint || '/api/weather/progs/', origin).href.replace(/\/?$/, '/')),
    progs: new ProgsClient(new URL(progsEndpoint || '/api/weather/progs/', origin).href.replace(/\/?$/, '/')),
    radar: new RadarClient(new URL(radarEndpoint || '/api/weather/radar/', origin).href.replace(/\/?$/, '/')),
    motion: new RadarMotionClient(new URL(radarEndpoint || '/api/weather/radar/', origin).href.replace(/\/?$/, '/')) });
  const input = createLayerInput<WeatherAwcInput & { revision?: string }>();
  const navDataDemand = selectLayerStore(input, state => state?.awcEnabled && state.awcPireps
    ? ['airports', 'navaids', 'fixes'] as const : [] as const);
  const sampleRouteWinds = createRouteWindClient(grids);
  const routeWindContext = selectLayerStore(controller, state => ({
    selectedTime: routeDepartureTime(state),
    weatherHistory: state.selectedTime !== null && state.selectedTime <= state.now,
    revision: `${state.forecastRetry}/${state.wind.products.winds.manifest?.checkedAt ?? ''}`,
  }));
  function Details() {
    const state = useLayerSnapshot(input);
    return <WeatherDetails controller={controller} revision={state?.revision} />;
  }
  return {
    definition: { id: 'weather-awc', title: 'AWC Weather' },
    storage: pluginStorage, preferences: weatherAwcPreferences, input, controller,
    publicApi: scope => ({ navDataDemand: scope.store(navDataDemand), routeWindContext: scope.store(routeWindContext),
      selectDepartureTime: scope.command(controller.selectDepartureTime),
      sampleRouteWinds: scope.command((points, signal) => sampleRouteWinds(points, AbortSignal.any([signal, scope.signal]))),
      retryRouteWinds: scope.command(() => grids.retryCatalog('winds')),
      primaryAction: scope.command(point => {
      const action = controller.pirepAction(point); return action && { ...action, select: scope.command(action.select) };
    }), contextActions: scope.command(point => [controller.pirepAction(point), ...controller.contextActions(point)].filter(action => !!action)
      .map(action => ({ ...action, select: scope.command(action.select) }))) }),
    connect(_bridge, scope) {
      scope.add(controller.connectClock());
      scope.observe(input, value => { if (value) controller.configure(value); });
    },
    controls: [{ id: 'weather-awc', section: { id: 'awc-weather', title: 'AWC Weather' }, Component: () => <WeatherControls controller={controller} /> }],
    panels: [
      { id: 'weather-awc-pireps', title: 'PIREP in View', Component: () => <PirepDetails controller={controller} />, close: controller.closePireps },
      { id: 'weather-awc', title: 'AWC Weather toolbox', Component: () => <WeatherToolbox controller={controller} /> },
      { id: 'weather-awc-details', title: 'Weather advisory details', Component: Details, close: controller.clearSelection },
    ],
    mapContribution: { id: 'weather-awc', async load() {
      const { createWeatherMap } = await import('./map');
      return [createWeatherMap(controller)];
    } },
    dispose: controller.dispose,
  } satisfies LayerPlugin & PluginExports<WeatherAwcApi> & { input: typeof input; controller: typeof controller };
}
