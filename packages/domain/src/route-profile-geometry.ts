import type { PointGeometry } from '@zlayer/contracts';
import { distanceNm } from './geographic.js';
import { greatCircleCoordinates, routeLegCoordinates } from './route-geometry.js';
import type { RoutePlan, RouteWaypoint } from './route-model.js';
import { routeFlightSequence } from './route-sequence.js';

type Coordinate = PointGeometry['coordinates'];
export type ProfileGeometryPoint = { point: RouteWaypoint; distanceNm: number; incomingIndex?: number };
export type ProfileGeometryLeg = {
  from: RouteWaypoint; to: RouteWaypoint; coordinates: Coordinate[];
  startNm: number; endNm: number; estimated: boolean; hold: boolean;
  /** Only measured legs contribute to NavLog distance, time and fuel. */
  routeLegIndex?: number;
};

/** Index by occurrence, never by name or coordinate. A procedure join has zero
 * length. An unmeasured connection remains a gap even at a repeated fix. */
export function routeProfileGeometry(plan: RoutePlan) {
  const sequence = routeFlightSequence(plan);
  const legs: ProfileGeometryLeg[] = [], points: ProfileGeometryPoint[] = [];
  const measured = new Map(plan.legs.map((leg, index) => [leg.to, { leg, index }]));
  const connections = new Map(plan.planningConnections?.map(link => [link.to, link]));
  const spans = new Map<RouteWaypoint, { to?: RouteWaypoint; coordinates: Coordinate[]; hold: boolean }[]>();
  for (const path of plan.terminalPaths ?? []) for (const span of path.spans) {
    if (span.kind !== 'schematic' || span.from === undefined || span.coordinates.length < 2) continue;
    const from = path.waypoints[span.from]!;
    if (!spans.has(from)) spans.set(from, []);
    spans.get(from)!.push({ ...(span.to === undefined ? {} : { to: path.waypoints[span.to]! }),
      coordinates: span.coordinates, hold: span.symbol === 'hold' });
  }

  let distance = 0;
  const append = (from: RouteWaypoint, to: RouteWaypoint, coordinates: Coordinate[],
    source: number | 'estimated' | 'hold' | 'join') => {
    const startNm = distance;
    for (let i = 1; i < coordinates.length; i++) distance += distanceNm(coordinates[i - 1]!, coordinates[i]!);
    legs.push({ from, to, coordinates, startNm, endNm: distance, hold: source === 'hold',
      estimated: source === 'estimated' || source === 'hold',
      ...(typeof source === 'number' ? { routeLegIndex: source } : {}) });
  };
  for (const [index, point] of sequence.entries()) {
    const previous = sequence[index - 1];
    if (previous) {
      const incoming = measured.get(point);
      const span = spans.get(previous)?.find(item => item.to === point);
      if (incoming?.leg.from === previous) append(previous, point, routeLegCoordinates(incoming.leg), incoming.index);
      else if (span) append(previous, point, span.coordinates, 'estimated');
      else if (point.procedureJoin) append(previous, point, [point.feature.geometry.coordinates], 'join');
      else {
        const start = connections.get(point)?.start;
        const prefix = start && spans.get(previous)?.find(item => !item.to && distanceNm(item.coordinates.at(-1)!, start) < 1e-7);
        const connector = greatCircleCoordinates(start ?? previous.feature.geometry.coordinates, point.feature.geometry.coordinates);
        append(previous, point, prefix ? [...prefix.coordinates, ...connector.slice(1)] : connector, 'estimated');
      }
    }
    // Capture the inbound segment before appending any circuit at this fix.
    points.push({ point, distanceNm: distance, ...(previous ? { incomingIndex: legs.length - 1 } : {}) });
    for (const span of spans.get(point) ?? []) if (span.to === point) append(point, point, span.coordinates, span.hold ? 'hold' : 'estimated');
  }
  return { legs, points };
}
