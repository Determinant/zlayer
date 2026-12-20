import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { RouteFlight, RoutePlan } from '@zlayer/domain';
import { createLayerStore, type LayerStore } from '../../core/layers/store';
import { useOnline } from '../../core/use-online';
import { createFlightScheduler } from './flight-scheduler';
import type { MagneticModel } from '../../core/geo/magnetic-model';
import { navLogRows } from './navlog-rows';
import type { RouteWindContext, RouteWinds, WeatherAwcApi } from '../weather-awc/public';
import { bindRouteFlight, routeFlightInput } from './flight-input';

const absent = createLayerStore<WeatherAwcApi | undefined>(undefined);
const noContext = createLayerStore<RouteWindContext>({ selectedTime: null, revision: '' });
type FlightInput = ReturnType<typeof routeFlightInput> & { api: WeatherAwcApi | undefined;
  selectedTime: number | null };
type FlightRequest = { owner: { input: FlightInput; attempt: number; online: boolean }; departureTime: number };
type Snapshot = { request: FlightRequest; flight: RouteFlight; forecast?: RouteWinds };
type Result = { request: FlightRequest; snapshot?: Snapshot; error?: string; timedOut?: boolean };
export type DepartureSelection = { time: number | null; weatherHistory: boolean; select(time: number | null): void };
export type RouteFlightState = RouteFlight & { log: ReturnType<typeof navLogRows>; windStatus: string; windError?: string; departureTime?: number;
  departureSelection?: DepartureSelection; forecast?: RouteWinds; retryWinds?: () => void };

/** Coverage includes estimated routing. A zero-duration join needs no forecast. */
function windSummary(input: FlightInput, flight?: RouteFlight, error?: string) {
  if (!input.plan.profile?.aircraft) return 'Select aircraft to calculate altitudes, time, fuel and winds';
  if (!input.baseline.profile.legs.length) return 'Add another waypoint to calculate the flight';
  if (!input.api) return 'No wind data · still-air estimate';
  if (!flight) return error ? 'Winds unavailable · still-air estimate' : 'Loading winds · still-air estimate';
  if (flight.legs.some(leg => leg.blocked)) return 'Wind exceeds aircraft capability · affected times unavailable';
  if (flight.profile.legs.some(leg => !leg.path.length)) return 'Altitude constraints unresolved · affected times unavailable';
  if (!flight.legs.some(leg => leg.windCoverage > 0)) return 'Still air · outside wind coverage';
  return flight.legs.every(leg => leg.minutes === 0 || leg.windCoverage > .999999)
    ? 'Forecast winds' : '* Partial winds · still air outside coverage';
}

/** One calculation feeds the always-visible totals, NavLog and terrain profile. */
export function useRouteFlight(plan: RoutePlan, provider: LayerStore<WeatherAwcApi | undefined> | undefined,
  { model = null, partial = false }: { model?: MagneticModel | null; partial?: boolean } = {}): RouteFlightState {
  const source = provider ?? absent;
  const api = useSyncExternalStore(source.subscribe, source.getSnapshot, absent.getSnapshot);
  const settings = api?.routeWindContext ?? noContext;
  const { selectedTime, weatherHistory = false, revision } = useSyncExternalStore(settings.subscribe, settings.getSnapshot, noContext.getSnapshot), online = useOnline();
  const resolved = useMemo(() => routeFlightInput(plan), [plan]), { baseline } = resolved;
  const [result, setResult] = useState<Result>();
  const [attempt, setAttempt] = useState(0);
  // Equivalent reference reloads reuse the calculation. Its key covers every
  // flight input; displayed waypoint references are rebound below.
  const input = useMemo<FlightInput>(() => ({ ...resolved, api, selectedTime }), [resolved.key, api, selectedTime]);
  const refresh = useRef<((request: FlightRequest) => void) | undefined>(undefined);
  const enabled = !!plan.profile?.aircraft && baseline.profile.legs.length > 0;
  const [tick, setTick] = useState(() => Math.floor(Date.now() / 300_000));
  // Forecast demand exists even with weather overlays off. Refresh visible
  // planning every five minutes and on resume, without a background weather loop.
  useEffect(() => {
    if (!api || !enabled) return;
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      setTick(Math.floor(Date.now() / 300_000));
      timer = setTimeout(update, 300_000);
    };
    document.addEventListener('visibilitychange', update); update();
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', update); };
  }, [api, enabled]);
  // Retrying a timeout starts a fresh deadline. Only an uninterrupted input
  // may retain its completed flight while a refresh is pending.
  const owner = useMemo(() => ({ input, attempt, online }), [input, attempt, online]);
  const request = useMemo<FlightRequest>(() => ({ owner, departureTime: input.selectedTime ?? Date.now() }),
    [owner, revision, tick]);
  useEffect(() => {
    const { input } = owner;
    if (!input.api || !enabled) return;
    const scheduler = createFlightScheduler<FlightRequest>(input, input.api.sampleRouteWinds, outcome => {
      if ('flight' in outcome) setResult({ request: outcome.request, snapshot: outcome });
      else setResult(previous => ({ ...outcome,
        ...(previous?.snapshot?.request.owner.input === input ? { snapshot: previous.snapshot } : {}) }));
    });
    refresh.current = scheduler.refresh;
    return () => { refresh.current = undefined; scheduler.dispose(); };
  }, [owner, enabled]);
  useEffect(() => { refresh.current?.(request); }, [request]);
  const current = result?.request === request || result?.timedOut && result.request.owner === owner ? result : undefined;
  // A background refresh must not briefly substitute a different still-air
  // climb. Retain the completed flight and its provenance until replacement;
  // edits, forecast-time selection and provider changes invalidate it immediately.
  const snapshot = api && result?.snapshot?.request.owner.input === input ? result.snapshot : undefined;
  const flight = useMemo(() => snapshot ? snapshot.request.owner.input.plan === plan ? snapshot.flight
    : bindRouteFlight(snapshot.flight, baseline.profile) : undefined, [snapshot, plan, baseline]);
  const windStatus = windSummary(input, flight, current?.error);
  const displayed = flight ?? baseline;
  const departureTime = snapshot?.request.departureTime ?? request.departureTime;
  const log = useMemo(() => {
    const rows = navLogRows(plan, model, departureTime, displayed.profile, displayed.legs);
    return partial ? { ...rows, incomplete: true } : rows;
  }, [plan, model, departureTime, displayed, partial]);
  const forecast = snapshot?.forecast;
  const now = Date.now();
  const stale = forecast && (forecast.stale || !online ||
    forecast.checkedAt !== undefined && now < forecast.checkedAt ||
    forecast.freshUntil !== undefined && now > forecast.freshUntil);
  const refreshStatus = flight && current?.error ? ' · refresh failed' : flight && !current ? ' · refreshing winds' : '';
  return { ...displayed, log, windStatus: windStatus + (stale ? ' · outdated forecast' : '') + refreshStatus,
    ...(current?.error && api && enabled ? { windError: current.error, retryWinds: () => { api.retryRouteWinds(); setAttempt(value => value + 1); } } : {}),
    ...(api ? { departureTime,
      departureSelection: { time: selectedTime, weatherHistory, select: time => {
        api.selectDepartureTime(time);
        if (time === null) setAttempt(value => value + 1);
      } } } : {}),
    ...(forecast ? { forecast } : {}) };
}
