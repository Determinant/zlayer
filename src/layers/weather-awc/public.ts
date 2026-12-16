import type { MapContextAction } from '../../core/map/selection';
import type { FlightWindPoint, WindVector } from '@zlayer/domain';
import type { LayerStore } from '../../core/layers/store';

export type RouteWindContext = { selectedTime: number | null; revision: string };
export type RouteWinds = { samples: readonly (WindVector | null)[]; runTime: number; checkedAt?: number; stale: boolean };
export type WeatherAwcApi = {
  primaryAction?(point: { x: number; y: number }): MapContextAction | undefined;
  contextActions(point: { x: number; y: number }): MapContextAction[];
  readonly routeWindContext: LayerStore<RouteWindContext>;
  /** Shares Weather's selection; accepts any future departure, or null for Now. */
  selectDepartureTime(time: number | null): void;
  /** Batched MSL samples, independent of displayed wind altitude/overlay. Missing coverage stays null. */
  sampleRouteWinds(points: readonly FlightWindPoint[], signal: AbortSignal): Promise<RouteWinds>;
  /** Explicit retry expires the shared catalog check/backoff; immutable inputs remain reusable. */
  retryRouteWinds(): void;
};
