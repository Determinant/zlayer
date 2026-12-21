import { useEffect, useMemo, useState } from 'react';
import { cruiseTas, type AircraftPerformance, type FlightWindPoint, type WindVector } from '@zlayer/domain';
import { withAbort } from '../../core/data/abort';
import { elapsedTime, formatTimestamp } from '../../core/format/time';
import type { MagneticModel } from '../../core/geo/magnetic-model';
import { OnDemandRefresh } from '../../core/layers/on-demand-refresh';
import { createLayerStore } from '../../core/layers/store';
import { useLayerSnapshot } from '../../core/layers/use-snapshot';
import { useOnline } from '../../core/use-online';
import type { RoutesApi } from '../routes/public';
import { routeWindIsStale } from '../weather-awc/data';
import type { RouteWindContext, RouteWinds, WeatherAwcApi } from '../weather-awc/public';
import { cruiseEstimate, cruiseWindPoint, formatBearing, type measure } from './measurement';

const noContext = createLayerStore<RouteWindContext>({ selectedTime: null, revision: '' });

type Forecast = Omit<RouteWinds, 'samples'> & { departure: number; point: FlightWindPoint; wind: WindVector | null };

function useCruiseWinds(weather: WeatherAwcApi | undefined, { start, end }: ReturnType<typeof measure>,
  altitudeFt: number, tasKt: number, online: boolean) {
  const { selectedTime, revision } = useLayerSnapshot(weather?.routeWindContext ?? noContext);
  const input = useMemo(() => weather && ({ weather, start, end, altitudeFt, tasKt, selectedTime }),
    [weather, start, end, altitudeFt, tasKt, selectedTime]);
  const [result, setResult] = useState<{ input: NonNullable<typeof input>; forecast?: Forecast;
    status?: 'refreshing' | 'failed' }>();
  useEffect(() => {
    if (!input) { setResult(undefined); return; }
    // A background check must never replace a known headwind or blocked track
    // with a still-air estimate. Only a matching sample can survive a refresh.
    const retainWind = (status: 'refreshing' | 'failed') => setResult(previous => {
      if (previous?.input === input && previous.forecast?.wind) return { ...previous, status };
      return status === 'failed' ? { input, status } : undefined;
    });
    const refresh = new OnDemandRefresh({
      intervalMs: 300_000,
      onState: loading => { if (loading) retainWind('refreshing'); },
      onError: () => retainWind('failed'),
      async refresh(_, signal) {
        const departure = input.selectedTime ?? Date.now();
        const point = cruiseWindPoint(input.start, input.end, input.altitudeFt, departure, input.tasKt);
        const bounded = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
        const { samples, ...source } = await withAbort(input.weather.sampleRouteWinds([point], bounded), bounded);
        if (samples.length !== 1) throw new Error('Incomplete ruler wind response');
        if (!signal.aborted) setResult({ input, forecast: { ...source, wind: samples[0] ?? null, point, departure } });
      },
    });
    const update = () => refresh.setDemand(['cruise'], !document.hidden);
    document.addEventListener('visibilitychange', update);
    update();
    return () => { document.removeEventListener('visibilitychange', update); refresh.destroy(); };
  }, [input, revision, online]);
  return input && result?.input === input ? result : undefined;
}

type FlightProps = {
  weather: WeatherAwcApi | undefined; measurement: ReturnType<typeof measure>; model: MagneticModel | null;
  windEnabled: boolean; onToggleWind(): void;
};

export function RulerFlight({ routes, ...props }: FlightProps & { routes: RoutesApi }) {
  const { profile } = useLayerSnapshot(routes.plan);
  if (!profile?.aircraft) return <p className="ruler-prompt">Set aircraft in NavLog for time &amp; fuel</p>;
  return <Cruise {...props} aircraft={profile.aircraft} altitudeFt={profile.cruiseAltitudeFt} />;
}

function Cruise({ weather, measurement, model, aircraft, altitudeFt, windEnabled, onToggleWind }: FlightProps & {
  aircraft: AircraftPerformance; altitudeFt: number;
}) {
  const provider = windEnabled ? weather : undefined;
  const tasKt = cruiseTas(aircraft, altitudeFt);
  const online = useOnline();
  const result = useCruiseWinds(provider, measurement, altitudeFt, tasKt, online);
  const forecast = result?.forecast;
  const stale = forecast && routeWindIsStale(forecast, online);
  const estimate = cruiseEstimate(measurement, { cruiseTasKt: tasKt, cruiseFuelGph: aircraft.cruiseFuelGph }, model, forecast);
  const altitude = `${altitudeFt.toLocaleString('en-US')} ft`;
  const status = !provider ? 'Still air' : !result ? 'Still air · Loading'
    : !forecast ? 'Still air · No data' : !forecast.wind ? 'Still air · No coverage'
    : [stale && 'Outdated forecast', result.status === 'failed' && 'Refresh failed',
      result.status === 'refreshing' && 'Refreshing'].filter(Boolean).join(' · ');
  const details = useMemo(() => [aircraft.name, aircraft.cruiseIasKt === undefined ? `${tasKt} KTAS`
    : `${aircraft.cruiseIasKt} KIAS (≈${tasKt.toFixed(1)} KTAS)`, `${altitude} MSL`,
    aircraft.cruiseFuelGph !== undefined && `${aircraft.cruiseFuelGph} US gal/h`,
    forecast && `Departure ${formatTimestamp(forecast.departure)}`, forecast && `Midpoint ${formatTimestamp(forecast.point.time)}`,
    forecast && `HRRR run ${formatTimestamp(forecast.runTime)}`]
    .filter(Boolean).join(' · '), [aircraft, tasKt, altitude, forecast]);
  return <div className="ruler-flight" role="group" aria-label="Cruise estimate" title={details} aria-description={details}>
    {estimate ? <dl>
      <div><dt title="Wind-corrected heading at the midpoint">HDG</dt><dd>{formatBearing(estimate.heading, estimate.magnetic)}</dd></div>
      <div><dt title="Groundspeed at the midpoint">GS</dt><dd>{Math.round(estimate.speedKt)} kt</dd></div>
      <div><dt title="Estimated time en route (hours:minutes)">ETE</dt><dd>{elapsedTime(estimate.minutes)}</dd></div>
      <div><dt>Fuel US gal</dt><dd>{estimate.gallons?.toFixed(1) ?? '—'}</dd></div>
    </dl> : <strong className="ruler-reference">Wind prevents holding track</strong>}
    <div className="ruler-conditions">
      <div>Cruise {altitude}
        {status && <div className={forecast?.wind && (stale || result?.status === 'failed') ? 'ruler-reference' : undefined}>
          {status}
        </div>}
      </div>
      {weather && <button className="ui-switch ui-switch--compact" type="button" role="switch" aria-checked={windEnabled}
        title="Use midpoint wind for heading, groundspeed, time and fuel" onClick={onToggleWind}>
        Winds <span className="switch" aria-hidden="true"><i /></span>
      </button>}
    </div>
  </div>;
}
