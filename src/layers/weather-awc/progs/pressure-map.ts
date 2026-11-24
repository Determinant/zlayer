import type { GlobalPressureArtifact } from '@zlayer/contracts';
import type { Map } from 'maplibre-gl';
import { createSourceSubmission } from '../../../core/map/source-submission';
import type { WeatherController } from '../controller';
import { SURFACE_COLORS } from './palette';

const SOURCE = 'weather-awc-global-pressure';
export const PRESSURE_LAYERS = [`${SOURCE}-lines`, `${SOURCE}-labels`] as const;
export function mountGlobalPressureMap(map: Map, controller: WeatherController, before: string) {
  let key = '', active: AbortController | undefined, destroyed = false;
  let retry = controller.getSnapshot().progsRetry, catalog = controller.getSnapshot().pressure.snapshot;
  const visibility = (visible: boolean) => {
    for (const id of PRESSURE_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
  };
  const clear = () => {
    for (const id of [...PRESSURE_LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(SOURCE)) map.removeSource(SOURCE);
  };
  const submission = createSourceSubmission(map, SOURCE, error => {
    active?.abort(); active = undefined; visibility(false);
    controller.setPressureDisplay({ loading: false, error: `Global pressure unavailable: ${error instanceof Error ? error.message : String(error)}` });
  });
  const update = () => {
    if (destroyed) return;
    const state = controller.getSnapshot(), p = state.preferences;
    const file = p.awcEnabled && p.awcProgs && p.awcProgsIsobars ? controller.pressureSelection() : undefined;
    const identity = file ? `${file.validTime}:${file.leadHours}:${file.sourceHash}:${file.sha256}:${file.byteLength}` : '';
    const refreshed = catalog !== state.pressure.snapshot && !state.pressure.restored && !state.pressure.error;
    const recover = !!state.pressureDisplay.error && (retry !== state.progsRetry || refreshed);
    retry = state.progsRetry; catalog = state.pressure.snapshot;
    if (key === identity && !recover) return;
    key = identity; active?.abort(); active = undefined; submission.invalidate(); visibility(false);
    if (recover) clear();
    controller.setPressureDisplay({ loading: !!file });
    if (!file) { clear(); return; }
    const task = active = new AbortController(), version = submission.begin();
    let rendering: Promise<void> | undefined;
    const render = async (value: GlobalPressureArtifact) => {
      task.signal.throwIfAborted();
      if (!map.getSource(SOURCE)) {
        const anchor = map.getLayer('weather-awc-progs-isobars') ? 'weather-awc-progs-isobars' : before;
        map.addSource(SOURCE, { type: 'geojson', attribution: 'NOAA / GFS', tolerance: 0,
          data: { type: 'FeatureCollection', features: [] } });
        map.addLayer({ id: PRESSURE_LAYERS[0], type: 'line', source: SOURCE,
          layout: { visibility: 'none', 'line-join': 'round' },
          paint: { 'line-color': SURFACE_COLORS.ISOBAR, 'line-width': 1.2 } }, anchor);
        map.addLayer({ id: PRESSURE_LAYERS[1], type: 'symbol', source: SOURCE,
          layout: { visibility: 'none', 'symbol-placement': 'line', 'symbol-spacing': 300,
            'text-field': ['to-string', ['get', 'pressureHpa']], 'text-font': ['Noto Sans Bold'], 'text-size': 12 },
          paint: { 'text-color': SURFACE_COLORS.ISOBAR, 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 } }, anchor);
      }
      const accepted = await submission.submit(version, { type: 'FeatureCollection', features: value.lines.map(line => ({
        type: 'Feature', id: line.id, properties: { pressureHpa: line.pressureHpa },
        geometry: { type: 'LineString', coordinates: line.coordinates },
      })) });
      if (!accepted || task.signal.aborted) return;
      visibility(true);
      controller.setPressureDisplay({ loading: false, validTime: value.validTime, runTime: value.runTime });
    };
    const fail = (error: unknown) => { if (!task.signal.aborted) submission.reject(version, error); };
    const ready = (value: GlobalPressureArtifact) => {
      if (!rendering && !task.signal.aborted) rendering = render(value).catch(fail);
    };
    // Display authenticated bytes before optional persistence completes, while
    // retaining cancellation ownership until both loading and rendering settle.
    void controller.loadPressure(file, task.signal, ready).then(async value => { ready(value); await rendering; })
      .catch(fail).finally(() => { if (active === task) active = undefined; });
  };
  return { update, destroy() {
    destroyed = true; active?.abort(); submission.destroy(); clear(); controller.setPressureDisplay({ loading: false });
  } };
}
