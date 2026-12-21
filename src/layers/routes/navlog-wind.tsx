import type { FlightLegPerformance } from '@zlayer/domain';
import { WindArrow } from '../../core/ui/wind-arrow';
import { formatTimestamp } from '../../core/format/time';
import type { RouteFlightState } from './use-route-flight';

export function NavLogWind({ performance }: { performance: FlightLegPerformance | undefined }) {
  if (!performance || performance.tailwindKt === null) return null;
  const value = performance.tailwindKt, knots = Math.round(Math.abs(value));
  const direction = !knots ? 'cross' : value < 0 ? 'head' : 'tail';
  const label = direction === 'head' ? 'Headwind' : direction === 'tail' ? 'Tailwind' : 'Along-track wind';
  const partial = performance.windCoverage < .999999;
  const description = `${label}: ${knots} kt · integrated along the leg at planned altitudes${partial ? ' · partial forecast coverage' : ''}`;
  return <span className={`navlog-wind is-${direction}wind`} role="img" aria-label={description} title={description}>
    <WindArrow className="navlog-wind-arrow" direction={direction} />
    <strong aria-hidden="true">{knots}</strong><span aria-hidden="true">{partial ? '*' : ''}</span>
  </span>;
}

export function NavLogWindDetails({ flight }: { flight: RouteFlightState }) {
  if (!flight.windError && flight.departureTime === undefined && !flight.forecast) return null;
  return <details className="ui-disclosure ui-disclosure--compact navlog-wind-details">
    <summary>{flight.windError ? 'Wind failure details' : 'Wind source & timing'}</summary>
    {flight.windError && <p className="ui-note navlog-warning">{flight.windError}</p>}
    <dl className="navlog-source-fields ui-meta">
      {flight.departureTime !== undefined && <div><dt>Departure</dt><dd>{formatTimestamp(flight.departureTime)}</dd></div>}
      {flight.forecast && <div><dt>HRRR run</dt><dd>{formatTimestamp(flight.forecast.runTime)}</dd></div>}
    </dl>
    {flight.forecast && <p className="ui-meta">Winds sampled along the route at planned altitudes and times. Missing coverage uses still air.{flight.windError && ' The previous forecast remains in use.'}</p>}
  </details>;
}
