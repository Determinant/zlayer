import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { calculateWindFlight, type RouteFlight, type RoutePlan } from '@zlayer/domain';
import { createLayerStore, type LayerStore } from '../../core/layers/store';
import { useOnline } from '../../core/use-online';
import { withAbort } from '../../core/data/abort';
import type { RouteWindContext, RouteWinds, WeatherAwcApi } from '../weather-awc/public';
import { bindRouteFlight, routeFlightInput } from './flight-input';

const absent = createLayerStore<WeatherAwcApi | undefined>(undefined);
const noContext = createLayerStore<RouteWindContext>({ selectedTime: null, revision: '' });
type FlightInput = ReturnType<typeof routeFlightInput> & { api: WeatherAwcApi | undefined;
  selectedTime: number | null; online: boolean; attempt: number };
type FlightRequest = { input: FlightInput; departureTime: number; revision: string; tick: number };
type Snapshot = { request: FlightRequest; flight: RouteFlight; forecast?: RouteWinds };
type Result = { request: FlightRequest; snapshot?: Snapshot; error?: string; timedOut?: boolean };
const matches = (snapshot: Snapshot | undefined, input: FlightInput) => snapshot?.request.input.key === input.key &&
  snapshot.request.input.api === input.api && snapshot.request.input.selectedTime === input.selectedTime;
export type DepartureSelection = { time: number | null; select(time: number | null): void };
export type RouteFlightState = RouteFlight & { windStatus: string; windError?: string; departureTime?: number;
  departureSelection?: DepartureSelection; forecast?: RouteWinds; retryWinds?: () => void };

/** One calculation feeds the always-visible totals, NavLog and terrain profile. */
export function useRouteFlight(plan: RoutePlan, provider?: LayerStore<WeatherAwcApi | undefined>): RouteFlightState {
  const source = provider ?? absent;
  const api = useSyncExternalStore(source.subscribe, source.getSnapshot, absent.getSnapshot);
  const settings = api?.routeWindContext ?? noContext;
  const { selectedTime, revision } = useSyncExternalStore(settings.subscribe, settings.getSnapshot, noContext.getSnapshot), online = useOnline();
  const resolved = useMemo(() => routeFlightInput(plan), [plan]), { baseline } = resolved;
  const [result, setResult] = useState<Result>();
  const [attempt, setAttempt] = useState(0);
  // Equivalent reference reloads reuse the calculation. Its key covers every
  // flight input; displayed waypoint references are rebound below.
  const input = useMemo<FlightInput>(() => ({ ...resolved, api, selectedTime, online, attempt }), [resolved.key, api, selectedTime, online, attempt]);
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
  const request = useMemo<FlightRequest>(() => ({ input, departureTime: input.selectedTime ?? Date.now(), revision, tick }), [input, revision, tick]);
  useEffect(() => {
    const { api, plan, baseline } = input;
    if (!api || !enabled) return;
    const controller = new AbortController();
    let latest: FlightRequest | undefined, active = false, timedOut = false;
    const run = async () => {
      active = true;
      while (latest && !controller.signal.aborted && !timedOut) {
        const request = latest; latest = undefined;
        const deadline = new AbortController(), signal = AbortSignal.any([controller.signal, deadline.signal]);
        const timer = setTimeout(() => deadline.abort(new DOMException('Wind calculation timed out', 'TimeoutError')), 180_000);
        let forecast: RouteWinds | undefined;
        try {
          // Bound the UI wait even if a provider/worker stops settling its promises.
          const flight = await withAbort(calculateWindFlight(plan, request.departureTime, async (points, signal) => {
            forecast = await api.sampleRouteWinds(points, signal); return forecast.samples;
          }, signal, baseline.profile), signal);
          if (!controller.signal.aborted) setResult({ request, snapshot: { request, flight, ...(forecast ? { forecast } : {}) } });
        } catch (error) {
          timedOut = deadline.signal.aborted;
          if (timedOut) latest = undefined;
          if (!controller.signal.aborted) setResult(previous => ({ request, timedOut,
            ...(matches(previous?.snapshot, input) ? { snapshot: previous!.snapshot! } : {}),
            error: error instanceof Error ? error.message : 'Wind forecast unavailable' }));
        } finally { clearTimeout(timer); }
      }
      active = false;
    };
    // Background updates coalesce to the latest request; foreground input changes
    // dispose this owner immediately. A timeout stays settled until a new owner.
    refresh.current = request => { if (timedOut) return; latest = request; if (!active) void run(); };
    return () => { refresh.current = undefined; controller.abort(); };
  }, [input, enabled]);
  useEffect(() => { refresh.current?.(request); }, [request]);
  const current = result?.request === request || result?.timedOut && result.request.input === input ? result : undefined;
  // A background refresh must not briefly substitute a different still-air
  // climb. Retain the completed flight and its provenance until replacement;
  // edits, forecast-time selection and provider changes invalidate it immediately.
  const snapshot = api && matches(result?.snapshot, input) ? result!.snapshot : undefined;
  const flight = useMemo(() => snapshot ? snapshot.request.input.plan === plan ? snapshot.flight
    : bindRouteFlight(snapshot.flight, baseline.profile) : undefined, [snapshot, plan, baseline]);
  // Status describes the whole computed profile, including estimated routing.
  const legs = flight?.legs ?? [];
  const covered = legs.some(leg => leg.windCoverage > 0), complete = legs.length > 0 && legs.every(leg => leg.windCoverage > .999999);
  const windStatus = !enabled ? 'Select aircraft performance for time, fuel and winds'
    : !api ? 'No wind data · still-air estimate' : !flight ? current?.error ? 'Winds unavailable · still-air estimate' : 'Loading winds · still-air estimate'
        : legs.some(leg => leg.blocked) ? 'Wind exceeds aircraft capability · affected times unavailable'
          : flight?.profile.legs.some(leg => !leg.path.length) ? 'Altitude constraints unresolved · affected times unavailable'
          : `${covered ? complete ? 'Forecast winds' : '* Partial winds · still air outside coverage' : 'Still air · outside wind coverage'}${snapshot?.forecast?.stale ? ' · outdated forecast' : ''}`;
  return { ...(flight ?? baseline), windStatus: `${windStatus}${flight && current?.error ? ' · refresh failed' : flight && !current ? ' · refreshing winds' : ''}`,
    ...(current?.error && api && enabled ? { windError: current.error, retryWinds: () => { api.retryRouteWinds(); setAttempt(value => value + 1); } } : {}),
    ...(api ? { departureTime: snapshot?.request.departureTime ?? request.departureTime,
      departureSelection: { time: selectedTime, select: time => {
        api.selectDepartureTime(time);
        if (time === null) setAttempt(value => value + 1);
      } } } : {}),
    ...(snapshot?.forecast ? { forecast: snapshot.forecast } : {}) };
}
