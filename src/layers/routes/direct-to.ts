import type { GeoPointFeature, PointGeometry } from '@zlayer/contracts';
import { createRouteEntry, routeCoordinateFeature, routeTokenForFeature,
  type RouteDraft, type RoutePlan, type RouteWaypoint } from '@zlayer/domain';
import type { GpsSnapshot } from '../../core/gps/service';
import { GPS_STALE_MS } from '../../core/gps/position';
import { routeItemsForPoint } from './removal';
import { entryForFeature, entryForRoutePoint, sameRouteDraft } from './draft';

export type DirectToAction = (feature: GeoPointFeature, point?: RouteWaypoint) => void;

/** A retained last position is not a current fix. Recheck even after a modal closes. */
export function directToPosition({ state, fix }: GpsSnapshot, now = Date.now()): PointGeometry['coordinates'] | undefined {
  return state === 'tracking' && fix && now - fix.timestamp < GPS_STALE_MS
    ? fix.coordinates : undefined;
}

/** Trim to the selected occurrence, expanding only published items whose context
 * is cut away. Unrelated entries and unresolved suffix input stay intact. */
export function directToRoutePoint(draft: RouteDraft, plan: RoutePlan, point: RouteWaypoint,
  position: PointGeometry['coordinates']): RouteDraft {
  const index = plan.waypoints.indexOf(point);
  if (index < 0 || !sameRouteDraft(draft, plan)) return draft;
  if (point.owners.some(owner => owner.kind === 'approach')) {
    const { points, airport, problem } = approachRemainder(plan, point);
    if (problem || !airport) return draft;
    const { approach: _approach, arrival: _arrival, ...entry } = draft.entries[point.source.tokenIndex]!;
    return { ...draft, entries: [entryForPoint(routeCoordinateFeature(position)), ...points.map(entryForRoutePoint),
      { ...entry, ...(airport.feature.id ? { pinnedFeatureId: airport.feature.id } : {}) },
      ...draft.entries.slice(point.source.tokenIndex + 1)] };
  }
  const remaining = plan.waypoints.slice(index);
  const expand = directToExpansion(plan, point);
  if (expansionProblem(plan, point, remaining, expand)) return draft;
  const entries = draft.entries.slice(point.source.tokenIndex).flatMap(entry => {
    if (expand.has(entry.id)) return remaining.filter(candidate => candidate.source.entryId === entry.id)
      .map(entryForRoutePoint);
    // Pin the target so resolving from the new GPS origin cannot select a
    // different navigation feature with the same identifier.
    if (entry.id === point.edit?.entryId && point.feature.id && point.feature.properties.kind !== 'coordinate') return [{ ...entry, pinnedFeatureId: point.feature.id }];
    return [entry];
  });
  return { ...draft, entries: [entryForPoint(routeCoordinateFeature(position)), ...entries] };
}

/** A plain waypoint draft cannot represent a published gap or missing child.
 * Explain refusals before editing; the draft operation enforces the same guard. */
export function directToRouteProblem(plan: RoutePlan, point: RouteWaypoint): string | undefined {
  const index = plan.waypoints.indexOf(point);
  if (index < 0) return undefined;
  return point.owners.some(owner => owner.kind === 'approach') ? approachRemainder(plan, point).problem
    : expansionProblem(plan, point, plan.waypoints.slice(index), directToExpansion(plan, point));
}

/** A landing route ends at the airport, without the bundle's missed branch.
 * Check only the retained portion: an earlier gap or a missed leg is cut away. */
function approachRemainder(plan: RoutePlan, point: RouteWaypoint) {
  const airport = plan.waypoints.find(candidate => candidate.edit?.entryId === point.source.entryId && candidate.layer === 'airports');
  const points = plan.waypoints.slice(plan.waypoints.indexOf(point))
    .filter(candidate => candidate.source.entryId === point.source.entryId && candidate.approachPhase === 'approach');
  let problem: string | undefined;
  if (!airport || point.approachPhase !== 'approach') {
    problem = 'Choose a fix before the missed approach to create a direct route to the airport.';
  } else if (!points.at(-1)?.approachLandingEnd) {
    problem = `Direct to cannot preserve the incomplete final approach to ${airport.ident}.`;
  } else {
    for (const [index, to] of points.entries()) {
      if (to.approachHold) { problem = `Direct to cannot preserve the hold at ${to.ident} as ordinary waypoints.`; break; }
      if (!index) continue;
      const from = points[index - 1]!;
      const leg = plan.legs.find(leg => leg.from === from && leg.to === to);
      if (!leg) { problem = `Direct to would connect ${from.ident} to ${to.ident} across a route discontinuity.`; break; }
      if (leg.geometry && leg.geometry.length > 2) {
        problem = `Direct to cannot preserve the curved leg from ${from.ident} to ${to.ident} as ordinary waypoints.`; break;
      }
    }
  }
  return { points, airport, problem };
}

function directToExpansion(plan: RoutePlan, point: RouteWaypoint): Set<string> {
  const expand = new Set(point.edit ? [] : routeItemsForPoint(plan, point).map(entry => entry.id));
  if (!point.edit) expand.add(point.source.entryId);
  // Only a SID at or before the cut can lose its airport. Later departures
  // remain attached to their intermediate stops, including exposed TEC children.
  const tec = new Set(plan.tecRoutes.map(item => item.tokenIndex));
  for (const procedure of plan.procedures) {
    const atTargetAirport = point.layer === 'airports' && point.edit && procedure.tokenIndex === point.source.tokenIndex + 1;
    if (procedure.kind === 'departure' && (procedure.tokenIndex <= point.source.tokenIndex || atTargetAirport) && !tec.has(procedure.tokenIndex)) {
      expand.add(plan.entries[procedure.tokenIndex]!.id);
    }
  }
  return expand;
}

function expansionProblem(plan: RoutePlan, point: RouteWaypoint, remaining: RouteWaypoint[], expand: Set<string>): string | undefined {
  if (point.edit && plan.entries[point.source.tokenIndex]?.approach?.entry) return 'Remove the attached approach before going directly to the airport.';
  if (plan.entries[point.source.tokenIndex]?.arrival) return 'Remove the attached STAR before going directly to one of its points.';
  if (!point.edit && plan.entries[point.source.tokenIndex]?.departure?.codedBranches) return 'Remove the attached SID before going directly to one of its points.';
  if (point.edit && plan.entries[point.source.tokenIndex]?.departure) return 'Remove the attached SID before going directly to the airport.';
  const issue = plan.issues.find(issue => issue.tokenIndex >= point.source.tokenIndex &&
    expand.has(plan.entries[issue.tokenIndex]!.id));
  if (issue) return `Direct to cannot preserve the remaining ${issue.token} route: ${issue.message}.`;

  // Each slot represents an output entry. An unchanged published or unresolved
  // entry stays between its neighbors and retains its own connectivity rules.
  const slots = plan.entries.slice(point.source.tokenIndex).flatMap(entry => {
    if (expand.has(entry.id)) return remaining.filter(candidate => candidate.source.entryId === entry.id);
    return [remaining.find(candidate => candidate.edit?.entryId === entry.id)];
  });
  for (let i = 1; i < slots.length; i++) {
    const from = slots[i - 1], to = slots[i];
    if (from?.edit && plan.entries[from.source.tokenIndex]?.approach || to?.edit && plan.entries[to.source.tokenIndex]?.approach) continue;
    if (from && to && !plan.legs.some(leg => leg.from === from && leg.to === to)) {
      return `Direct to would connect ${from.ident} to ${to.ident} across a route discontinuity.`;
    }
  }
  return undefined;
}

export function directToFeature(feature: GeoPointFeature, position: PointGeometry['coordinates']): RouteDraft {
  return { entries: [entryForPoint(routeCoordinateFeature(position)), entryForPoint(feature)] };
}

function entryForPoint(feature: GeoPointFeature) {
  return entryForFeature(feature) ?? createRouteEntry(routeTokenForFeature(feature));
}
