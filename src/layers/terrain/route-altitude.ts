import { profileAltitudeAt, profilePathIndex, type FlightProfile, type ProfileLeg } from '@zlayer/domain';
import { profileLegSegments } from '../../core/geo/route-altitude';
import { distanceToSegment, nmPerWorldUnit, OUTER_NM, project, segmentForTile, segmentsForTile, type Point, type Segment, type Tile } from './geometry';

export type RouteAltitudeSegment = { line: Segment; startNm: number; endNm: number; path: ProfileLeg['path'] };

/** Keep one spatial segment per map edge. A climb can have hundreds of
 * performance samples, looked up only after projecting onto the nearest edge. */
export function routeAltitudeSegments(profile: FlightProfile): RouteAltitudeSegment[] {
  return profile.legs.flatMap(leg => profileLegSegments(leg).map(({ from, to, startNm, endNm }) => {
    const a = project(from), b = project(to);
    b[0] += Math.round(a[0] - b[0]);
    const first = Math.max(0, profilePathIndex(leg.path, startNm) - 1);
    const last = profilePathIndex(leg.path, endNm);
    return { line: [a, b] as Segment, startNm, endNm, path: leg.path.slice(first, last + 1) };
  }));
}

export function profileForTile(tile: Tile, profile: readonly RouteAltitudeSegment[]) {
  const select = segmentForTile(tile);
  return profile.flatMap(segment => {
    const line = select(segment.line);
    return line ? [{ ...segment, line }] : [];
  });
}

/** Use the same nearest point as the corridor mask. A displayed extension may
 * have no corresponding profile, even when a solved leg is close by. */
export function prepareRouteAltitude(profile: readonly RouteAltitudeSegment[]) {
  const prepared = profile.map(({ line: [a, b], startNm, endNm, path }) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    return { x: a[0], y: a[1], dx, dy, inverseLength: 1 / (dx * dx + dy * dy || 1), startNm, endNm, path };
  });
  return (x: number, y: number, corridorDistance: number): number | null => {
    let altitude: number | null = null;
    for (const s of prepared) {
      const dx = x - s.x, dy = y - s.y;
      const t = Math.max(0, Math.min(1, (dx * s.dx + dy * s.dy) * s.inverseLength));
      const distance = (dx - t * s.dx) ** 2 + (dy - t * s.dy) ** 2;
      // Allow sub-millimetre roundoff when comparing projected distances.
      if (Math.abs(distance - corridorDistance ** 2) > 1e-12 * (2 * corridorDistance + 1e-12)) continue;
      // On coincident passes use the lower solution. An unsolved pass is unknown.
      const ft = profileAltitudeAt(s.path, t === 1 ? s.endNm : s.startNm + t * (s.endNm - s.startNm));
      if (ft === null) return null;
      altitude = altitude === null ? ft : Math.min(altitude, ft);
    }
    return altitude;
  };
}

export function labelAltitude(profile: readonly RouteAltitudeSegment[], segments: readonly Segment[]) {
  return (coordinate: Point) => {
    const point = project(coordinate);
    // Use the same world wrapping and local candidate selection as the worker.
    const z = 13, tile = { z, x: Math.floor(point[0] * 2 ** z), y: Math.floor(point[1] * 2 ** z) };
    let nearest = Infinity;
    for (const line of segmentsForTile(tile, segments)) nearest = Math.min(nearest, distanceToSegment(point, line));
    if (nearest * nmPerWorldUnit(point[1]) > OUTER_NM) return null;
    return prepareRouteAltitude(profileForTile(tile, profile))(point[0], point[1], nearest);
  };
}
