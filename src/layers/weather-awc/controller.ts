import type { PirepState } from './pireps/client';
import { createPirepLocations } from './pireps/locations';
import type { NavigationData } from '@zlayer/contracts';
import type { MagneticModel } from '../../core/geo/magnetic-model';
import { type RadarFile, type RadarContours, awcGridProduct, type AwcAdvisoryProduct, type AwcGridField, type AwcGridProduct } from '@zlayer/contracts';
import { createLayerStore } from '../../core/layers/store';
import { createLayerEvents } from '../../core/layers/events';
import type { MapContextAction } from '../../core/map/selection';
import type { AdvisoryState } from './client';
import { createGridController, type GridState } from './grids/controller';
import type { DecodedGrid } from './grids/format';
import { weatherAwcPreferences, type WeatherAwcPreferences } from './preferences';
import { surfaceFrame, type SurfaceStates } from './progs/time';
import type { RadarState } from './radar/client';
import { isSurfacePressureLabel } from './progs/palette';
import type { GlobalPressureState } from './progs/pressure-client';
import { globalPressureFrame, globalPressureShown } from './progs/pressure-time';
import type { GlobalPressureFile, GlobalPressureArtifact } from '@zlayer/contracts';
import type { ProgsCoverageState } from './progs/coverage-client';
import { progsCoverageFrame } from './progs/coverage-time';
import type { ProgsCoverageFile } from '@zlayer/contracts';
import { createProductRefresh, type WeatherClients } from './product-refresh';
import { mountWeatherClock } from './clock';
import { createPreparationDemand } from './grids/preparation-demand';
import { createWeatherSelectors, reconcileWeatherTime } from './selection';
import type { RadarMotionState } from './radar/motion-client';
import type { RadarMotionFile, RadarMotionSnapshot } from '@zlayer/contracts';

export type WeatherAwcInput = WeatherAwcPreferences & {
  navigation?: NavigationData;
  magneticModel?: MagneticModel | undefined;
  change(patch: Partial<WeatherAwcPreferences>): void;
};
export type GridDisplay = { data: DecodedGrid; mode: AwcGridField; sld: boolean };
export type WeatherTimeProduct = AwcAdvisoryProduct | AwcGridProduct | 'progs' | 'radar';
export type WeatherState = {
  preferences: WeatherAwcPreferences;
  now: number;
  selectedTime: number | null;
  /** Typed ETDs survive catalog changes and return to Now when they elapse. */
  selectedTimeSource: 'timeline' | 'departure';
  selectedIds: string[];
  gridPoint?: { longitude: number; latitude: number } | undefined;
  grid: GridState;
  wind: GridState;
  windDisplay?: DecodedGrid | undefined;
  windRenderError?: string | undefined;
  gridDisplay?: GridDisplay | undefined;
  gridRenderError?: string | undefined;
  /** Explicit recovery requests; healthy renderers keep their current resources. */
  forecastRetry: number;
  products: Record<AwcAdvisoryProduct, AdvisoryState>;
  advisoryRetry: number;
  advisoryDisplay: { loading: boolean; ids: string[]; error?: string };
  pireps: PirepState;
  pirepRetry: number;
  pirepView: string[];
  pirepSelection: { id?: string; request: number } | null;
  pirepHighlight?: string | undefined;
  pirepDisplay: { loading: boolean; error?: string };
  radar: RadarState;
  radarRetry: number;
  radarDisplay: { loading: boolean; sites: string[]; error?: string };
  radarMotion: RadarMotionState;
  radarMotionDisplay: { loading: boolean; cells: number; stations: number; oldest?: number; newest?: number; error?: string };
  progs: SurfaceStates;
  /** Inactive selection metadata survives release of decoded pressure charts. */
  retainedProgsTimes?: readonly number[] | undefined;
  progsRetry: number;
  pressure: GlobalPressureState;
  pressureDisplay: { loading: boolean; validTime?: number; runTime?: number; error?: string };
  coverage: ProgsCoverageState;
  coverageDisplay: { loading: boolean; validTime?: number; error?: string };
  progsRenderError?: string | undefined;
};
export const shadedGrid = (state: WeatherState): GridState => state.preferences.awcGridMode === 'temperature' ? state.wind : state.grid;
/** One status per requested data stream, even when temperature and barbs share it.
 * Every requested renderer must commit before that stream is ready. */
export function forecastStreams(state: WeatherState) {
  const p = state.preferences, shading = awcGridProduct(p.awcGridMode);
  const products: AwcGridProduct[] = !p.awcEnabled ? [] : [
    ...(shading && shading !== 'winds' ? [shading] : []),
    ...(p.awcWindBarbs || shading === 'winds' ? ['winds' as const] : []),
  ];
  return products.map(product => {
    const grid = product === 'winds' ? state.wind : state.grid, record = grid.products[product];
    const shade = product === shading, barbs = product === 'winds' && p.awcWindBarbs;
    const shaded = shade && state.gridDisplay?.mode === p.awcGridMode ? state.gridDisplay.data : undefined;
    const symbols = barbs ? state.windDisplay : undefined;
    const renderError = (shade ? state.gridRenderError : undefined) || (barbs ? state.windRenderError : undefined);
    return { product, grid, record, shown: shaded ?? symbols, renderError, error: grid.error || renderError,
      loading: grid.loading || !record.manifest && record.loading,
      rendering: !!grid.data && (shade && grid.data !== shaded || barbs && grid.data !== symbols) };
  });
}
export function forecastPreparation(state: WeatherState) {
  const tasks = forecastStreams(state).map(({ grid }) => grid.preparation).filter(task => !!task);
  if (!tasks.length) return undefined;
  // A newly enabled stream may still be discovering its total. Its pending
  // metadata must not erase completed saves from the other stream.
  return tasks.reduce((sum, task) => ({
    ready: sum.ready + task.ready, total: sum.total + task.total,
    failed: sum.failed + task.failed, limited: sum.limited || !!task.limited,
  }), { ready: 0, total: 0, failed: 0, limited: false });
}
export function createWeatherController(clients: WeatherClients) {
  const { grids: gridClient, radar: radarClient, motion: motionClient, coverage: coverageClient, pressure: pressureClient } = clients;
  const altitudeControls = createLayerEvents<'icing' | 'winds'>();
  const gridController = gridClient && createGridController(gridClient, grid => acceptGrid({ grid }));
  const windController = gridClient && createGridController(gridClient, wind => acceptGrid({ wind }), ['winds']);
  const emptyGrid = (): GridState => ({ products: { clouds: { loading: false }, icing: { loading: false }, winds: { loading: false } }, loading: false });
  const store = createLayerStore<WeatherState>({ preferences: weatherAwcPreferences.select({}), now: Date.now(),
    selectedTime: null, selectedTimeSource: 'timeline', selectedIds: [], forecastRetry: 0, advisoryRetry: 0, advisoryDisplay: { loading: false, ids: [] },
    grid: gridController?.getSnapshot() ?? emptyGrid(), wind: windController?.getSnapshot() ?? emptyGrid(),
    pireps: { loading: false }, pirepRetry: 0, pirepView: [], pirepSelection: null, pirepDisplay: { loading: false },
    radar: { loading: false }, radarRetry: 0, radarDisplay: { loading: false, sites: [] },
    radarMotion: { loading: false }, radarMotionDisplay: { loading: false, cells: 0, stations: 0 },
    pressure: { loading: false }, pressureDisplay: { loading: false },
    coverage: { loading: false }, coverageDisplay: { loading: false },
    progsRetry: 0, progs: { analysis: { loading: false }, forecast: { loading: false } },
    products: { gairmet: { loading: false }, sigmet: { loading: false }, cwa: { loading: false } } });
  const selectors = createWeatherSelectors();
  const pirepLocations = createPirepLocations();
  let input: WeatherAwcInput | undefined;
  let clock: ReturnType<typeof mountWeatherClock> | undefined;
  let pirepPicker: ((point: { x: number; y: number }) => string[]) | undefined;
  let pirepRequest = 0;
  const pirepHighlights = new Map<symbol, string>();
  let picker: ((point: { x: number; y: number }) => string[]) | undefined;
  let locate: ((point: { x: number; y: number }) => { longitude: number; latitude: number } | undefined) | undefined;
  const interaction = createPreparationDemand(() => syncGrid());
  const syncGrid = () => {
    const s = store.getSnapshot(), p = s.preferences;
    const winds = p.awcWindBarbs || p.awcGridMode === 'temperature', scalar = p.awcGridMode !== 'none' && p.awcGridMode !== 'temperature';
    const shared = { time: s.selectedTime ?? s.now, concurrency: winds && scalar ? 1 : 2, pausePreparation: interaction.paused,
      online: typeof navigator === 'undefined' || navigator.onLine, visible: typeof document === 'undefined' || document.visibilityState !== 'hidden' };
    gridController?.configure({ ...shared, enabled: p.awcEnabled, prepareTimeline: p.awcPrepareTimeline, mode: scalar ? p.awcGridMode : 'none', altitude: p.awcGridAltitude });
    windController?.configure({ ...shared, enabled: p.awcEnabled && winds, mode: 'temperature', altitude: p.awcWindAltitude,
      prepareTimeline: p.awcPrepareTimeline && p.awcGridMode === 'temperature' });
  };
  const reconcileAndPublish = (patch: Partial<WeatherState>) => {
    const next = reconcileWeatherTime({ ...store.getSnapshot(), ...patch }, Date.now(), selectors.forecastTimes);
    const resolved = next.preferences.awcEnabled && next.preferences.awcPireps
      ? pirepLocations(next.pireps.snapshot, input?.navigation, input?.magneticModel) : pirepLocations(undefined);
    if (next.pireps.resolved !== resolved) next.pireps = { ...next.pireps, resolved };
    store.publish(next);
  };
  const acceptGrid = (patch: Pick<Partial<WeatherState>, 'grid' | 'wind'>) => {
    const previous = store.getSnapshot();
    reconcileAndPublish(patch);
    // Discovery can retire the selected stop. Reconfigure only when that shared
    // selection changes, not on every child progress/receipt notification.
    const current = store.getSnapshot();
    if (current.selectedTime !== previous.selectedTime || current.selectedTime === null &&
      Math.floor(current.now / 3600_000) !== Math.floor(previous.now / 3600_000)) syncGrid();
  };
  const publishDisplay = (patch: Partial<WeatherState>) => store.publish({ ...store.getSnapshot(), ...patch });
  const emphasizePirep = () => {
    const pirepHighlight = [...pirepHighlights.values()].at(-1);
    if (pirepHighlight !== store.getSnapshot().pirepHighlight) publishDisplay({ pirepHighlight });
  };
  const products = createProductRefresh(clients, store.getSnapshot, patch => {
    reconcileAndPublish(patch); clock?.schedule(); syncGrid();
  });
  const demand = () => { products.demand(); syncGrid(); };
  const visibleAdvisories = () => selectors.visibleAdvisories(store.getSnapshot());
  const detach = () => {
    pirepHighlights.clear(); emphasizePirep();
    interaction.reset();
    clock?.stop(); clock = undefined;
    products.detach();
    picker = undefined; locate = undefined; pirepPicker = undefined;
    gridController?.detach();
    windController?.detach();
  };
  return {
    ...store, visibleAdvisories,
    setPirepPicker(next: typeof pirepPicker) { pirepPicker = next; },
    setPirepView(pirepView: string[]) {
      if (JSON.stringify(store.getSnapshot().pirepView) !== JSON.stringify(pirepView)) publishDisplay({ pirepView });
    },
    setPirepDisplay(pirepDisplay: WeatherState['pirepDisplay']) {
      if (JSON.stringify(store.getSnapshot().pirepDisplay) !== JSON.stringify(pirepDisplay)) publishDisplay({ pirepDisplay });
    },
    showPireps(id?: string) {
      const p = store.getSnapshot().preferences;
      if (p.awcEnabled && p.awcPireps) publishDisplay({ pirepSelection: { ...(id ? { id } : {}), request: ++pirepRequest } });
    },
    highlightPirep(id: string) {
      const token = Symbol(); pirepHighlights.set(token, id); emphasizePirep();
      // A row releases only its own hover/focus, preserving newer interactions.
      return () => { if (pirepHighlights.delete(token)) emphasizePirep(); };
    },
    closePireps() {
      pirepHighlights.clear(); publishDisplay({ pirepSelection: null, pirepHighlight: undefined });
    },
    pirepAction(point: { x: number; y: number }): MapContextAction | undefined {
      const p = store.getSnapshot().preferences, id = pirepPicker?.(point)[0];
      if (!p.awcEnabled || !p.awcPireps || !id) return undefined;
      return { id: 'weather-awc:pirep', label: 'Inspect PIREPs', select: () => {
        if (store.getSnapshot().preferences.awcEnabled && store.getSnapshot().preferences.awcPireps)
          publishDisplay({ pirepSelection: { id, request: ++pirepRequest } });
      } };
    },
    checkPireps() {
      const state = store.getSnapshot();
      if (!state.preferences.awcEnabled || !state.preferences.awcPireps) return;
      if (state.pirepDisplay.error) publishDisplay({ pirepRetry: state.pirepRetry + 1 });
      products.checkPireps(); demand();
    },
    forecastTimes: () => selectors.forecastTimes(store.getSnapshot()),
    forecastChanges: () => selectors.forecastChanges(store.getSnapshot()),
    setAdvisoryDisplay(advisoryDisplay: WeatherState['advisoryDisplay']) {
      if (JSON.stringify(store.getSnapshot().advisoryDisplay) !== JSON.stringify(advisoryDisplay)) publishDisplay({ advisoryDisplay });
    },
    retryAdvisories() {
      reconcileAndPublish({ advisoryRetry: store.getSnapshot().advisoryRetry + 1 });
      products.retry(['advisories']); demand();
    },
    loadRadar(file: RadarFile, signal: AbortSignal, onReady?: (value: RadarContours) => void) {
      if (!radarClient) throw new Error('Radar client is unavailable');
      return radarClient.load(file, signal, onReady);
    },
    setRadarDisplay(radarDisplay: WeatherState['radarDisplay']) {
      if (JSON.stringify(store.getSnapshot().radarDisplay) !== JSON.stringify(radarDisplay)) publishDisplay({ radarDisplay });
    },
    loadRadarMotion(file: RadarMotionFile, signal: AbortSignal, onReady?: (value: RadarMotionSnapshot) => void) {
      if (!motionClient) throw new Error('Storm motion client is unavailable');
      return motionClient.load(file, signal, onReady);
    },
    setRadarMotionDisplay(radarMotionDisplay: WeatherState['radarMotionDisplay']) {
      if (JSON.stringify(store.getSnapshot().radarMotionDisplay) !== JSON.stringify(radarMotionDisplay)) publishDisplay({ radarMotionDisplay });
    },
    retryRadar() {
      reconcileAndPublish({ radarRetry: store.getSnapshot().radarRetry + 1 });
      products.retry(['motion', 'radar']); demand();
    },
    pressureSelection() {
      const state = store.getSnapshot();
      return globalPressureFrame(state.pressure.snapshot, state.selectedTime, state.now);
    },
    loadPressure(file: GlobalPressureFile, signal: AbortSignal, onReady?: (value: GlobalPressureArtifact) => void) {
      if (!pressureClient) throw new Error('Global pressure client is unavailable');
      return pressureClient.load(file, signal, onReady);
    },
    setPressureDisplay(pressureDisplay: WeatherState['pressureDisplay']) {
      if (JSON.stringify(store.getSnapshot().pressureDisplay) !== JSON.stringify(pressureDisplay)) publishDisplay({ pressureDisplay });
    },
    coverageSelection() {
      const state = store.getSnapshot();
      return progsCoverageFrame(state.coverage.snapshot, state.selectedTime, state.now);
    },
    loadCoverage(file: ProgsCoverageFile, signal: AbortSignal) {
      if (!coverageClient) throw new Error('NDFD coverage client is unavailable');
      return coverageClient.load(file, signal);
    },
    setCoverageDisplay(coverageDisplay: WeatherState['coverageDisplay']) {
      if (JSON.stringify(store.getSnapshot().coverageDisplay) !== JSON.stringify(coverageDisplay)) publishDisplay({ coverageDisplay });
    },
    surfaceSelection() {
      const s = store.getSnapshot();
      return surfaceFrame(s.progs, s.selectedTime, s.now);
    },
    retryProgs() {
      reconcileAndPublish({ progsRetry: store.getSnapshot().progsRetry + 1 });
      products.retry(['progs', 'coverage', 'pressure']);
      demand();
    },
    setProgsRenderError(progsRenderError: string | undefined) {
      if (store.getSnapshot().progsRenderError !== progsRenderError) publishDisplay({ progsRenderError });
    },
    altitudeControls: altitudeControls.events,
    showAltitudeControls(product: 'icing' | 'winds') { altitudeControls.emit(product); },
    setForecastInteraction(source: 'map' | 'controls', active: boolean) {
      interaction.set(source, active); syncGrid();
    },
    setWindDisplay(windDisplay: DecodedGrid | undefined) { if (store.getSnapshot().windDisplay !== windDisplay) publishDisplay({ windDisplay }); },
    setWindRenderError(windRenderError: string | undefined) { if (store.getSnapshot().windRenderError !== windRenderError) publishDisplay({ windRenderError }); },
    setGridDisplay(gridDisplay: GridDisplay | undefined) {
      const previous = store.getSnapshot().gridDisplay;
      if (previous?.data !== gridDisplay?.data || previous?.mode !== gridDisplay?.mode || previous?.sld !== gridDisplay?.sld) publishDisplay({ gridDisplay });
    },
    setGridRenderError(gridRenderError: string | undefined) { if (store.getSnapshot().gridRenderError !== gridRenderError) publishDisplay({ gridRenderError }); },
    configure(next: WeatherAwcInput) {
      const referencesChanged = input?.navigation !== next.navigation || input?.magneticModel !== next.magneticModel;
      input = next;
      const preferences = weatherAwcPreferences.select(next);
      if (JSON.stringify(preferences) !== JSON.stringify(store.getSnapshot().preferences)) {
        // Preference changes update the inspected weather without dismissing it.
        // Keep selection identities stable so stowed details do not reopen.
        const previous = store.getSnapshot().preferences;
        const pirepSelection = !preferences.awcEnabled || !preferences.awcPireps ? null
          : !previous.awcEnabled || !previous.awcPireps ? { request: ++pirepRequest } : store.getSnapshot().pirepSelection;
        if (!pirepSelection) { pirepHighlights.clear(); emphasizePirep(); }
        reconcileAndPublish(preferences.awcEnabled ? { preferences, pirepSelection } : { preferences, pirepSelection, selectedIds: [], gridPoint: undefined });
        clock?.schedule();
      } else if (referencesChanged) reconcileAndPublish({});
      demand();
    },
    change(patch: Partial<WeatherAwcPreferences>) {
      if ('awcGridAltitude' in patch || 'awcWindAltitude' in patch || 'awcGridMode' in patch) interaction.pause();
      input?.change(patch);
    },
    retryForecasts() {
      reconcileAndPublish({ forecastRetry: store.getSnapshot().forecastRetry + 1 });
      gridController?.retry(); windController?.retry();
    },
    selectTime(time: number | null) {
      if (time !== store.getSnapshot().selectedTime) interaction.pause();
      if (time === null || selectors.forecastTimes(store.getSnapshot()).includes(time)) {
        reconcileAndPublish({ selectedTime: time, selectedTimeSource: 'timeline', selectedIds: [], gridPoint: undefined });
        clock?.schedule();
      }
      syncGrid();
    },
    selectDepartureTime(time: number | null) {
      if (time !== null && (!Number.isFinite(time) || !Number.isFinite(new Date(time).getTime()) || time < Date.now())) return;
      if (time !== store.getSnapshot().selectedTime) interaction.pause();
      reconcileAndPublish({ selectedTime: time, selectedTimeSource: 'departure', selectedIds: [], gridPoint: undefined });
      clock?.schedule(); syncGrid();
    },
    clearSelection() { reconcileAndPublish({ selectedIds: [], gridPoint: undefined }); },
    setLocator(next: typeof locate) { locate = next; },
    setPicker(next: typeof picker) { picker = next; },
    contextActions(point: { x: number; y: number }): MapContextAction[] {
      if (!store.getSnapshot().preferences.awcEnabled) return [];
      const ids = picker?.(point) ?? [], gridPoint = locate?.(point);
      if (!ids.length && !gridPoint) return [];
      return [{ id: 'weather-awc:inspect', label: 'Inspect weather', select() {
        if (!store.getSnapshot().preferences.awcEnabled) return;
        // Keep the geographic selection, not a pixel that can move with the camera.
        const visible = new Set(visibleAdvisories().map(advisory => advisory.id));
        const s = store.getSnapshot();
        const showPressure = s.preferences.awcProgsIsobars && !globalPressureShown(s);
        if (s.preferences.awcProgs && !s.progsRenderError) for (const feature of surfaceFrame(s.progs, s.selectedTime, s.now).frame?.features ?? []) {
          if (showPressure || feature.kind !== 'ISOBAR' && !isSurfacePressureLabel(feature)) visible.add(feature.id);
        }
        const selectedIds = ids.filter(id => visible.has(id));
        const currentPoint = store.getSnapshot().gridDisplay || store.getSnapshot().windDisplay ? gridPoint : undefined;
        if (selectedIds.length || currentPoint) reconcileAndPublish({ selectedIds, gridPoint: currentPoint });
      } }];
    },
    attach() {
      detach();
      syncGrid(); gridController?.attach(); windController?.attach();
      products.attach();
      clock = mountWeatherClock(store.getSnapshot, () => { reconcileAndPublish({ now: Date.now() }); demand(); });
    },
    detach,
  };
}
export type WeatherController = ReturnType<typeof createWeatherController>;
