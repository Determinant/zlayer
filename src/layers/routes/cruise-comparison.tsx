import { useMemo, useState } from 'react';
import { profileAltitudeValid, type RoutePlan } from '@zlayer/domain';
import type { LayerStore } from '../../core/layers/store';
import type { WeatherAwcApi } from '../weather-awc/public';
import { useRouteFlight, type RouteFlightState } from './use-route-flight';

type ComparisonProps = {
  plan: RoutePlan; weather: LayerStore<WeatherAwcApi | undefined> | undefined;
  onUse(altitude: number): void;
};

/** Only the open disclosure requests forecasts. Previews never publish to the map. */
export function CruiseComparison({ flight, ...props }: ComparisonProps & { flight: RouteFlightState }) {
  const [open, setOpen] = useState(false);
  const current = props.plan.profile!.cruiseAltitudeFt;
  return <details className="ui-disclosure ui-disclosure--slim profile-compare" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Compare cruise targets</summary>
    {open && <>
      <p className="ui-meta">Only default cruise changes. Crossings, leg edits and aircraft stay fixed.</p>
      {[current - 2000, current, current + 2000].filter(profileAltitudeValid).map(ft => ft === current
        ? <Estimate key={ft} plan={props.plan} flight={flight} />
        : <Alternative key={ft} {...props} altitude={ft} partial={flight.log.incomplete} />)}
    </>}
  </details>;
}

function Alternative({ plan, weather, altitude, partial, onUse }: ComparisonProps & { altitude: number; partial: boolean }) {
  const preview = useMemo(() => ({ ...plan, profile: { ...plan.profile!, cruiseAltitudeFt: altitude } }), [plan, altitude]);
  const flight = useRouteFlight(preview, weather, { partial });
  return <Estimate plan={preview} flight={flight} onUse={onUse} />;
}

function Estimate({ plan, flight, onUse }: { plan: RoutePlan; flight: RouteFlightState; onUse?(ft: number): void }) {
  const { destination, arrival, incomplete } = flight.log;
  if (!destination) return null;
  const altitude = plan.profile!.cruiseAltitudeFt, label = altitude.toLocaleString('en-US');
  const { minutes, gallons } = destination.totalConsumption;
  const issues = flight.profile.issues;
  return <div className="profile-estimate">
    <div>
      <strong>{label} ft</strong> · {minutes === null ? '—' : Math.round(minutes)} min · {gallons?.toFixed(1) ?? '—'} gal
      <div className="ui-meta">{flight.windStatus}{incomplete && ' · Known legs only'}{arrival === 'overhead' && ' · Overhead'}</div>
      {issues.length > 0 && <div className="ui-meta navlog-warning">{issues[0]}{issues.length > 1 && ` (+${issues.length - 1})`}</div>}
    </div>
    {onUse ? <button className="ui-button ui-button--slim" type="button" aria-label={`Use ${label} ft cruise target`}
      onClick={() => onUse(altitude)}>Use</button> : <span className="ui-meta">Current</span>}
  </div>;
}
