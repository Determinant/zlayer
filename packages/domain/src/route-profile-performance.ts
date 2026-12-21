import type { AircraftPerformance, CruiseSpeedInput, ProfileLeg, RouteProfileIntent } from './route-profile.js';
import { planningTas } from './route-profile-atmosphere.js';

export type ProfileConsumption = { minutes: number | null; gallons: number | null };

export function cruiseTas(aircraft: CruiseSpeedInput, altitudeFt: number): number {
  return aircraft.cruiseTasKt ?? planningTas(aircraft.cruiseIasKt, altitudeFt);
}

/** One phase rule for the altitude solver and both wind/still-air consumption. */
export function profilePhasePerformance(leg: ProfileLeg, aircraft: AircraftPerformance, change: number, altitudeFt: number) {
  const vertical = change > 1e-7 ? leg.climb.mode === 'custom' ? leg.climb.performance : aircraft.climb[leg.climb.mode]
    : change < -1e-7 ? aircraft.descent : undefined;
  if (change > 1e-7 && !vertical) return undefined;
  return { tas: vertical ? vertical.tasKt ?? planningTas(vertical.iasKt, altitudeFt) : cruiseTas(aircraft, altitudeFt),
    constantTas: vertical ? vertical.tasKt !== undefined : aircraft.cruiseTasKt !== undefined,
    fuel: vertical?.fuelGph ?? aircraft.cruiseFuelGph, rate: vertical?.rateFpm ?? 0 };
}

/** Still-air time/fuel fallback for the shared altitude solution. Vertical phases
 * retain selected ft/min. Level portions use cruise TAS at the solved altitude. */
export function profileLegConsumption(leg: ProfileLeg, intent: RouteProfileIntent): ProfileConsumption {
  const aircraft = intent.aircraft;
  if (!aircraft || !leg.path.length) return { minutes: null, gallons: null };
  let minutes = 0, gallons: number | null = 0;
  for (let i = 1; i < leg.path.length; i++) {
    const start = leg.path[i - 1]!, end = leg.path[i]!;
    const distance = end.distanceNm - start.distanceNm;
    if (distance <= 1e-9) continue;
    const change = end.altitudeFt - start.altitudeFt;
    const phase = profilePhasePerformance(leg, aircraft, change, (start.altitudeFt + end.altitudeFt) / 2);
    if (!phase) return { minutes: null, gallons: null };
    const duration = phase.rate ? Math.abs(change) / phase.rate : distance * 60 / phase.tas;
    const fuel = phase.fuel;
    minutes += duration;
    gallons = gallons === null || fuel === undefined ? null : gallons + duration * fuel / 60;
  }
  return { minutes, gallons };
}
