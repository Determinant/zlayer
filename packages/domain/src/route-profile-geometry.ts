import type { PointGeometry } from '@zlayer/contracts';
import { distanceNm } from './geographic.js';
import { greatCircleCoordinates, routeLegCoordinates } from './route-geometry.js';
import type { RoutePlan, RouteWaypoint } from './route-model.js';
import { routeFlightSequence } from './route-sequence.js';

type Coordinate = PointGeometry['coordinates'];
export type ProfileGeometryLeg = {
  from: RouteWaypoint; to: RouteWaypoint; coordinates: Coordinate[];
  startNm: number; endNm: number; estimated: boolean; hold: boolean;
};

/** Follow the displayed route without promoting its schematic geometry into
 * measured route legs. A displayed hold contributes one circuit, at its fix. */
export function routeProfileGeometry(plan: RoutePlan): {
  legs: ProfileGeometryLeg[]; points: { point: RouteWaypoint; distanceNm: number }[];
} {
  const sequence = routeFlightSequence(plan);
  const legs: ProfileGeometryLeg[] = [], points: { point: RouteWaypoint; distanceNm: number }[] = [];
  const spans = (plan.terminalPaths ?? []).flatMap(path => path.spans.flatMap(span =>
    span.kind !== 'gap' && span.from !== undefined && span.coordinates.length > 1
      ? [{ span, from: path.waypoints[span.from]!, to: span.to === undefined ? undefined : path.waypoints[span.to]! }] : []));
  let distance = 0;
  const append = (from: RouteWaypoint, to: RouteWaypoint, coordinates: Coordinate[], estimated: boolean, hold = false) => {
    const startNm = distance;
    distance += coordinates.slice(1).reduce((sum, coordinate, index) => sum + distanceNm(coordinates[index]!, coordinate), 0);
    legs.push({ from, to, coordinates, startNm, endNm: distance, estimated, hold });
  };
  for (const [index, point] of sequence.entries()) {
    const previous = sequence[index - 1];
    if (previous) {
      const span = spans.find(item => item.from === previous && item.to === point);
      const leg = plan.legs.find(item => item.from === previous && item.to === point);
      const connection = plan.planningConnections?.find(item => item.from === previous && item.to === point);
      if (span) append(previous, point, span.span.coordinates, span.span.kind === 'schematic');
      else if (leg) append(previous, point, routeLegCoordinates(leg), false);
      else {
        if (connection || distanceNm(previous.feature.geometry.coordinates, point.feature.geometry.coordinates) >= 1e-7) {
          const prefix = connection?.start && spans.find(item => item.from === previous && !item.to &&
            distanceNm(item.span.coordinates.at(-1)!, connection.start!) < 1e-7);
          // Unknown entries have no location to sample. Use the displayed direct
          // connection between known fixes, retaining its estimated status.
          const connector = greatCircleCoordinates(connection?.start ?? previous.feature.geometry.coordinates, point.feature.geometry.coordinates);
          append(previous, point, prefix ? [...prefix.span.coordinates, ...connector.slice(1)] : connector, true);
        } else {
          // Separate procedure occurrences can share a boundary coordinate.
          append(previous, point, [previous.feature.geometry.coordinates, point.feature.geometry.coordinates], false);
        }
      }
    }
    points.push({ point, distanceNm: distance });
    for (const { span } of spans.filter(item => item.from === point && item.to === point)) {
      append(point, point, span.coordinates, span.kind === 'schematic', span.symbol === 'hold');
    }
  }
  return { legs, points };
}
