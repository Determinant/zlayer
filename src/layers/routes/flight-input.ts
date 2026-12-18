import { calculateFlightProfile, DEFAULT_ROUTE_PROFILE, profilePointKey,
  type FlightProfile, type RouteFlight, type RoutePlan, type RouteWaypoint } from '@zlayer/domain';

/** Numerical identity excludes resolver revisions and display-only metadata.
 * Keep geometry, altitude bounds, aircraft and occurrence identities together. */
export function routeFlightInput(plan: RoutePlan) {
  const profile = calculateFlightProfile(plan);
  const point = (p: RouteWaypoint) => [profilePointKey(p), p.ident, p.layer, p.feature.properties.elevationFt, p.approachLandingEnd,
    p.procedureAltitude];
  // Only fixed inputs belong in this key. A runway can inherit its field
  // elevation from a hidden airport even if its own feature has no elevation.
  const key = JSON.stringify({ intent: plan.profile ?? DEFAULT_ROUTE_PROFILE,
    legs: profile.legs.map(l => [l.coordinates, l.routeLegIndex, l.estimated, l.hold]),
    points: profile.points.map(p => [point(p.point), p.incomingIndex, p.ground, p.fieldFt]),
  });
  const baseline: RouteFlight = { profile, legs: [] };
  return { key, plan, baseline };
}

/** A numerical solution can survive equivalent reference reloads, but table
 * lookups and edit callbacks must use the current plan's waypoint objects. */
export function bindRouteFlight(flight: RouteFlight, current: FlightProfile): RouteFlight {
  return { ...flight, profile: { ...flight.profile,
    points: flight.profile.points.map((p, i) => ({ ...p, point: current.points[i]!.point })),
    legs: flight.profile.legs.map((leg, i) => ({ ...leg, from: current.legs[i]!.from, to: current.legs[i]!.to })),
  } };
}
