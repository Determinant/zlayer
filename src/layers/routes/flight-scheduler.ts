import { calculateWindFlight, type RouteFlight } from '@zlayer/domain';
import { withAbort } from '../../core/data/abort';
import type { RouteWinds, WeatherAwcApi } from '../weather-awc/public';
import type { routeFlightInput } from './flight-input';

export type FlightOutcome<Request> =
  | { request: Request; flight: RouteFlight; forecast?: RouteWinds }
  | { request: Request; error: string; timedOut: boolean };

/** One scheduler per uninterrupted plan, provider and departure selection.
 * A new foreground input disposes it. Background refreshes share one pending slot. */
export function createFlightScheduler<Request extends { departureTime: number }>(
  { plan, baseline }: ReturnType<typeof routeFlightInput>,
  sample: WeatherAwcApi['sampleRouteWinds'],
  publish: (outcome: FlightOutcome<Request>) => void,
) {
  const lifetime = new AbortController();
  let pending: Request | undefined, running = false;

  async function solve(request: Request, signal: AbortSignal) {
    let forecast: RouteWinds | undefined;
    const flight = await calculateWindFlight(plan, request.departureTime, async (points, signal) => {
      const next = await sample(points, signal);
      if (forecast && forecast.runTime !== next.runTime) throw new Error('Wind forecast changed during calculation. Retry winds.');
      forecast = next;
      return forecast;
    }, signal, baseline.profile);
    return { request, flight, ...(forecast ? { forecast } : {}) };
  }

  async function run() {
    running = true;
    while (pending && !lifetime.signal.aborted) {
      const request = pending;
      pending = undefined;
      const deadline = new AbortController();
      const signal = AbortSignal.any([lifetime.signal, deadline.signal]);
      const timer = setTimeout(() => deadline.abort(new DOMException('Wind calculation timed out', 'TimeoutError')), 180_000);
      let outcome: FlightOutcome<Request>;
      try {
        // Settle even if the sampling provider ignores cancellation.
        outcome = await withAbort(solve(request, signal), signal);
      } catch (error) {
        outcome = { request, timedOut: deadline.signal.aborted,
          error: error instanceof Error ? error.message : 'Wind forecast unavailable' };
      } finally { clearTimeout(timer); }
      if (lifetime.signal.aborted) return;
      if (deadline.signal.aborted) dispose();
      publish(outcome);
    }
    running = false;
  }

  function dispose() {
    pending = undefined;
    lifetime.abort();
  }

  return {
    refresh(request: Request) {
      if (lifetime.signal.aborted) return;
      pending = request;
      if (!running) void run();
    },
    dispose,
  };
}
