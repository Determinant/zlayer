import { useMemo, useState } from 'react';
import { profileAltitudeValid, type RoutePlan } from '@zlayer/domain';
import { routeFlightInput } from './flight-input';
import { useFlightSolution, type FlightSolution, type RouteFlightState } from './use-route-flight';

type ComparisonProps = { plan: RoutePlan; flight: RouteFlightState; onUse(altitude: number): void };

/** Only the open disclosure requests forecasts. Previews never publish to the map. */
export function CruiseComparison({ flight, ...props }: ComparisonProps) {
  const [open, setOpen] = useState(false);
  const { comparison } = flight;
  const current = props.plan.profile!.cruiseAltitudeFt;
  return <details className="ui-panel-content ui-disclosure ui-disclosure--compact profile-compare" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Compare cruise targets</summary>
    {open && <>
      <p className="ui-meta">Only default cruise changes. Crossings, leg edits and aircraft stay fixed.</p>
      {!comparison ? <p className="ui-meta" role="status">{flight.windError
        ? 'Comparison unavailable. Retry winds to compare the same forecast.' : 'Waiting for current winds…'}</p>
        : [current - 2000, current, current + 2000].filter(profileAltitudeValid).map(ft => ft === current
        ? <Estimate key={ft} plan={props.plan} flight={flight} />
        : <Alternative key={ft} {...props} altitude={ft} flight={flight} cycle={comparison} />)}
    </>}
  </details>;
}

function Alternative({ plan, altitude, flight, cycle, onUse }: ComparisonProps & {
  altitude: number; cycle: NonNullable<RouteFlightState['comparison']>;
}) {
  const preview = useMemo(() => routeFlightInput({ ...plan, profile: { ...plan.profile!, cruiseAltitudeFt: altitude } }), [plan, altitude]);
  const alternative = useFlightSolution(preview, cycle, flight.trip.incomplete);
  const mismatch = alternative.forecast?.runTime !== flight.forecast?.runTime;
  if (alternative.pending || alternative.windError || mismatch) {
    return <div className="profile-estimate ui-meta" role="status">
      {altitude.toLocaleString('en-US')} ft · {alternative.pending ? 'Loading winds…'
        : alternative.windError ? 'Winds unavailable' : 'Different forecast'}
      {!alternative.pending && flight.retryWinds && <button type="button" className="ui-button ui-button--compact"
        aria-label={`Retry wind comparison at ${altitude.toLocaleString('en-US')} ft`} onClick={flight.retryWinds}>Retry</button>}
    </div>;
  }
  const current = coverageLabel(flight.trip.windCoverage), previewCoverage = coverageLabel(alternative.trip.windCoverage);
  return <Estimate plan={preview.plan} flight={alternative} onUse={onUse}
    differentCoverage={!!current && !!previewCoverage && current !== previewCoverage} />;
}

function coverageLabel(fraction: number | null) {
  if (fraction === null) return null;
  const percent = Math.round(fraction * 100);
  if (percent === 0 && fraction > 0) return '<1%';
  if (percent === 100 && fraction < 1) return '>99%';
  return `${percent}%`;
}

function Estimate({ plan, flight, onUse, differentCoverage }: {
  plan: RoutePlan; flight: FlightSolution; onUse?(ft: number): void; differentCoverage?: boolean;
}) {
  const { destination, arrival, incomplete, windCoverage } = flight.trip;
  if (!destination) return null;
  const altitude = plan.profile!.cruiseAltitudeFt, label = altitude.toLocaleString('en-US');
  const { minutes, gallons } = destination.totalConsumption;
  const issues = flight.profile.issues;
  return <div className="profile-estimate">
    <div>
      <strong>{label} ft</strong> · {minutes === null ? '—' : Math.round(minutes)} min · {gallons?.toFixed(1) ?? '—'} gal
      <div className="ui-meta">{windCoverage !== null && `${coverageLabel(windCoverage)} wind coverage · `}{flight.windStatus}{incomplete && ' · Known legs only'}{arrival === 'overhead' && ' · Overhead'}</div>
      {differentCoverage && <div className="ui-meta navlog-warning">Wind coverage differs from current. Time and fuel are not directly comparable.</div>}
      {issues.length > 0 && <div className="ui-meta navlog-warning">{issues[0]}{issues.length > 1 && ` (+${issues.length - 1})`}</div>}
    </div>
    {onUse ? <button className="ui-button ui-button--compact" type="button" aria-label={`Use ${label} ft cruise target`}
      onClick={() => onUse(altitude)}>Use</button> : <span className="ui-meta">Current</span>}
  </div>;
}
