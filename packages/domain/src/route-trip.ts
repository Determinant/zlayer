import { stillAirLegs, type FlightLegPerformance } from './route-flight.js';
import { calculateFlightProfile, DEFAULT_ROUTE_PROFILE, type FlightProfile } from './route-profile.js';
import type { ProfileConsumption } from './route-profile-performance.js';
import type { RoutePlan } from './route-model.js';

/** Measured trip and per-occurrence totals. Estimated connections advance the
 * wind solver's ETA, but never contribute to measured distance or restore totals. */
export function routeTrip(plan: RoutePlan, profile: FlightProfile = calculateFlightProfile(plan),
  performance: readonly FlightLegPerformance[] = [], partial = false) {
  const intent = plan.profile ?? DEFAULT_ROUTE_PROFILE;
  const metrics = performance.length ? performance : stillAirLegs(profile, intent);
  const unknown = { minutes: null, gallons: null };
  let totalNm = 0;
  let totalConsumption: ProfileConsumption = { minutes: 0, gallons: 0 };
  const sum = (a: ProfileConsumption, b: ProfileConsumption): ProfileConsumption => ({
    minutes: a.minutes === null || b.minutes === null ? null : a.minutes + b.minutes,
    gallons: a.gallons === null || b.gallons === null ? null : a.gallons + b.gallons,
  });
  const steps = profile.points.map(({ point: waypoint, incomingIndex: i }, index) => {
    const path = i === undefined ? undefined : profile.legs[i];
    const leg = path?.routeLegIndex === undefined ? undefined : plan.legs[path.routeLegIndex];
    const flight = leg && i !== undefined ? metrics[i] : undefined;
    const previous = profile.points[index - 1]?.point;
    const approach = plan.entries[waypoint.source.tokenIndex]?.approach;
    const firstApproachPoint = waypoint.approachPhase === 'approach' &&
      (!previous?.approachPhase || previous.source.entryId !== waypoint.source.entryId);
    const vectors = firstApproachPoint && approach?.entry?.transitionId === 'vectors';
    const gap = vectors ? 'vectors' as const : path?.estimated ? 'estimated' as const : undefined;
    const distance = leg?.distanceNm ?? null;
    const legConsumption = flight ?? unknown;
    // Even a zero-distance join breaks the trip if its two crossings conflict.
    if (gap || path && !path.path.length) totalConsumption = unknown;
    else if (leg) totalConsumption = sum(totalConsumption, legConsumption);
    totalNm += distance ?? 0;
    return { waypoint, leg, gap, performance: flight, distanceNm: distance, totalNm, legConsumption, totalConsumption };
  });
  // The log continues through the missed approach. Only a trailing missed
  // segment has a different endpoint for the bar's trip totals.
  const last = steps.at(-1);
  const landingIndex = last?.waypoint.approachPhase === 'missed' ? steps.findIndex(row =>
    row.waypoint.approachLandingEnd && row.waypoint.source.entryId === last.waypoint.source.entryId) : -1;
  const destinationIndex = landingIndex >= 0 ? landingIndex : steps.length - 1;
  const destination = steps[destinationIndex];
  const arrivalLeg = profile.points[destinationIndex]?.incomingIndex;
  const arrival = arrivalLeg === undefined ? undefined : profile.legs[arrivalLeg]?.arrivalStatus;
  // Use the same time and endpoint as trip fuel, excluding a trailing missed approach.
  const minutes = destination?.totalConsumption.minutes;
  let covered = 0;
  for (let i = 0; i <= destinationIndex; i++) {
    const flight = steps[i]!.performance;
    if (flight?.minutes) covered += flight.minutes * flight.windCoverage;
  }
  const windCoverage = minutes ? Math.min(1, covered / minutes) : null;
  return { steps, destination, arrival, landingIndex, windCoverage, incomplete: partial || plan.issues.length > 0 || plan.procedures.length > 0 ||
    !!plan.approachDepictions?.length || steps.some(row => row.gap !== undefined) };
}

export type RouteTrip = ReturnType<typeof routeTrip>;

/** The table keeps the missed approach. Plot only the journey to the landing. */
export function tripProfile(profile: FlightProfile, landingIndex: number): FlightProfile {
  if (landingIndex < 0) return profile;
  const end = profile.points[landingIndex]!.incomingIndex ?? -1;
  return { ...profile, points: profile.points.slice(0, landingIndex + 1), legs: profile.legs.slice(0, end + 1) };
}
