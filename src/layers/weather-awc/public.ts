import type { MapContextAction } from '../../core/map/selection';
import type { NavigationLayerId } from '@zlayer/contracts';
import type { FlightWindPoint, FlightWindBatch } from '@zlayer/domain';
import type { LayerStore } from '../../core/layers/store';

/** Flight planning uses a future selection or Now, even while inspecting past weather. */
export type RouteWindContext = { selectedTime: number | null; weatherHistory?: boolean; revision: string };
export type RouteWinds = FlightWindBatch & { runTime: number; checkedAt?: number; freshUntil?: number; stale: boolean };
export type WeatherAwcApi = {
  readonly navDataDemand?: LayerStore<readonly NavigationLayerId[]>;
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
