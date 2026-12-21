import { routeTrip, type FlightProfile, type FlightLegPerformance, type RoutePlan } from '@zlayer/domain';
import type { MagneticModel } from '../../src/core/geo/magnetic-model';
import { navLogRows as formatRows } from '../../src/layers/routes/navlog-rows';

export type { NavLogRow } from '../../src/layers/routes/navlog-rows';

export function navLogRows(plan: RoutePlan, model: MagneticModel | null, time?: number, profile?: FlightProfile,
  performance?: readonly FlightLegPerformance[]) {
  return formatRows(routeTrip(plan, profile, performance), model, time);
}
