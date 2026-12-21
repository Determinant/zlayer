import { distanceNm, interpolateProfileAltitude, profileAltitudeAt, profilePathIndex, type FlightProfile } from '@zlayer/domain';
import { project, nmPerWorldUnit, type Point, type Segment } from '../../core/geo/route-corridor';
import { GLIDE_CORRIDOR_NM } from './coverage';

/** Split at every geometry vertex and solved vertical-profile breakpoint. Null
 * heights retain unresolved/estimated portions as gaps, not nearby cruise. */
export type RouteAltitudeSegment = { line: Segment; fromFt: number | null; toFt: number | null; linear?: true };
export function routeAltitudeSegments(profile: FlightProfile | undefined): RouteAltitudeSegment[] {
  return profile?.legs.flatMap(leg => {
    const lengths = leg.coordinates.slice(1).map((point, i) => distanceNm(leg.coordinates[i]!, point));
    const length = lengths.reduce((sum, value) => sum + value, 0);
    let travelled = 0, breakpoint = 0;
    return lengths.flatMap((distance, i) => {
      const start = leg.startNm + travelled / length * (leg.endNm - leg.startNm);
      travelled += distance;
      const end = travelled === length ? leg.endNm : leg.startNm + travelled / length * (leg.endNm - leg.startNm);
      if (!(end > start)) return [];
      const a = project(leg.coordinates[i]!), b = project(leg.coordinates[i + 1]!);
      b[0] += Math.round(a[0] - b[0]);
      const shift = Math.floor((a[0] + b[0]) / 2);
      const at = (nm: number): Point => {
        const t = (nm - start) / (end - start);
        return [a[0] - shift + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      };
      while (breakpoint < leg.path.length && leg.path[breakpoint]!.distanceNm <= start) breakpoint++;
      const breaks = [start];
      while (breakpoint < leg.path.length && leg.path[breakpoint]!.distanceNm < end) breaks.push(leg.path[breakpoint++]!.distanceNm);
      breaks.push(end);
      return breaks.slice(1).map((nm, j) => ({ line: [at(breaks[j]!), at(nm)] as Segment,
        ...(leg.path[profilePathIndex(leg.path, nm)]?.linear ? { linear: true as const } : {}),
        fromFt: leg.estimated ? null : profileAltitudeAt(leg.path, breaks[j]!),
        toFt: leg.estimated ? null : profileAltitudeAt(leg.path, nm) }));
    });
  }) ?? [];
}

type Node = { left: number; top: number; right: number; bottom: number;
  children?: [Node, Node]; segments?: RouteAltitudeSegment[] };
function tree(segments: RouteAltitudeSegment[]): Node {
  const node: Node = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (const segment of segments) for (const [x, y] of segment.line) {
    node.left = Math.min(node.left, x); node.right = Math.max(node.right, x);
    node.top = Math.min(node.top, y); node.bottom = Math.max(node.bottom, y);
  }
  if (segments.length <= 8) node.segments = segments;
  else {
    const axis = node.right - node.left >= node.bottom - node.top ? 0 : 1;
    segments.sort((a, b) => a.line[0][axis] + a.line[1][axis] - b.line[0][axis] - b.line[1][axis]);
    const middle = segments.length >>> 1;
    node.children = [tree(segments.slice(0, middle)), tree(segments.slice(middle))];
  }
  return node;
}

/** A bounded nearest-segment query; the tree avoids scanning the entire route
 * for every coverage cell. All distances are local Mercator world units. */
export class RouteAltitudeIndex {
  readonly lines: Segment[];
  readonly root: Node | undefined;
  readonly minimumFt: number | null;
  readonly maximumFt: number | null;
  readonly constant: boolean;
  constructor(readonly segments: readonly RouteAltitudeSegment[]) {
    this.root = segments.length ? tree([...segments]) : undefined;
    this.lines = segments.map(s => s.line);
    let low = Infinity, high = -Infinity;
    for (const s of segments) if (s.fromFt !== null && s.toFt !== null) {
      low = Math.min(low, s.fromFt, s.toFt); high = Math.max(high, s.fromFt, s.toFt);
    }
    this.minimumFt = Number.isFinite(low) ? low : null;
    this.maximumFt = Number.isFinite(high) ? high : null;
    this.constant = low === high && segments.every(s => s.fromFt !== null && s.toFt !== null);
  }
  /** At radius zero, the exact nearest route height. For a coverage cell, a lower
   * bound over its disk: candidate nearest segments can be at most 2r farther
   * than the center's nearest segment, and projection varies by at most r.
   * Coincident passes take the lower height; an unresolved pass stays unknown. */
  altitudeAt(point: Point, radius = 0): number | null {
    if (!this.root) return null;
    const corridor = GLIDE_CORRIDOR_NM / nmPerWorldUnit(Math.max(point[1] - radius, Math.min(point[1] + radius, .5)));
    let best = corridor;
    const candidates: { segment: RouteAltitudeSegment; t: number; length: number; distance: number }[] = [];
    const visit = (node: Node, p: Point) => {
      const bound = (n: Node) => Math.hypot(Math.max(0, n.left - p[0], p[0] - n.right), Math.max(0, n.top - p[1], p[1] - n.bottom));
      if (bound(node) > best + 2 * radius + 1e-12) return;
      if (node.children) {
        const [a, b] = node.children;
        if (bound(a) <= bound(b)) { visit(a, p); visit(b, p); } else { visit(b, p); visit(a, p); }
      } else for (const segment of node.segments!) {
        const [a, b] = segment.line, dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
        const t = length ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (length * length))) : 0;
        const distance = Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
        if (distance <= best + 2 * radius + 1e-12) {
          best = Math.min(best, distance); candidates.push({ segment, t, length, distance });
        }
      }
    };
    const x = point[0] - Math.floor(point[0]);
    for (const shift of [0, -1, 1]) visit(this.root, [x + shift, point[1]]);
    if (best + radius > corridor) return null;
    let altitude = Infinity;
    for (const { segment, t, length, distance } of candidates) {
      if (distance > best + 2 * radius + 1e-12) continue;
      if (segment.fromFt === null || segment.toFt === null) return null;
      const reach = length ? radius / length : 0;
      altitude = Math.min(altitude, interpolateProfileAltitude(segment.fromFt, segment.toFt,
        t + (segment.toFt >= segment.fromFt ? -reach : reach), segment.linear));
    }
    return Number.isFinite(altitude) ? altitude : null;
  }
}
