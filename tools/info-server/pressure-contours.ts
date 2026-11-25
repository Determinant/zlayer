import { GLOBAL_PRESSURE_MAX_LINES, GLOBAL_PRESSURE_MAX_LINE_POSITIONS, GLOBAL_PRESSURE_MAX_POSITIONS,
  type PressureLine, type PressurePosition } from '@zlayer/contracts';
import { dateLineCrossing, wrapLongitude } from '../../src/layers/weather-awc/geographic';

/** Isolines of the sampled scalar field, not polygon outlines closed along a
 * raster boundary. Longitude is cyclic. Saddle cells use the bilinear asymptotic
 * decider; exact ties choose one deterministic topology without moving vertices. */
export function pressureContours(values: Float32Array, width: number, height: number): PressureLine[] {
  if (width < 4 || height < 3 || values.length !== width * height) throw new Error('Invalid global pressure grid');
  let minimum = Infinity, maximum = -Infinity;
  for (const value of values) {
    if (!Number.isFinite(value) || value < 50_000 || value > 120_000) throw new Error('Invalid pressure cell');
    minimum = Math.min(minimum, value); maximum = Math.max(maximum, value);
  }
  const lines: PressureLine[] = [];
  let positions = 0, nodesCreated = 0;
  const vertical = width * height;
  for (let level = Math.ceil(minimum / 400) * 400; level < maximum; level += 400) {
    type Node = { point: PressurePosition; a: number; b: number; visited: boolean };
    const nodes = new Map<number, Node>();
    const node = (id: number, x: number, y: number, a: number, b: number, dx: number, dy: number) => {
      if (!nodes.has(id)) {
        // Exact-level vertices can yield coincident intersections that tracing
        // later removes. Allow those while bounding total graph allocation too.
        if (++nodesCreated > 2 * GLOBAL_PRESSURE_MAX_POSITIONS) throw new Error('Global pressure contour graph exceeds its node limit');
        const f = (level - a) / (b - a);
        nodes.set(id, { point: [wrapLongitude((x + dx * f) * 360 / width), 90 - (y + dy * f) * 180 / (height - 1)], a: -1, b: -1, visited: false });
      }
      return id;
    };
    const link = (id: number, next: number) => {
      const value = nodes.get(id)!;
      if (value.a < 0) value.a = next;
      else if (value.b < 0) value.b = next;
      else throw new Error('Ambiguous pressure contour topology');
    };
    const connect = (a: number, b: number) => { link(a, b); link(b, a); };
    for (let y = 0; y < height - 1; y++) for (let x = 0; x < width; x++) {
      const right = (x + 1) % width;
      const a = values[y * width + x]!, b = values[y * width + right]!;
      const c = values[(y + 1) * width + right]!, d = values[(y + 1) * width + x]!;
      const mask = (a > level ? 1 : 0) | (b > level ? 2 : 0) | (c > level ? 4 : 0) | (d > level ? 8 : 0);
      if (mask === 0 || mask === 15) continue;
      const edges: number[] = [];
      if ((a > level) !== (b > level)) edges.push(node(y * width + x, x, y, a, b, 1, 0));
      if ((b > level) !== (c > level)) edges.push(node(vertical + y * width + right, right, y, b, c, 0, 1));
      if ((d > level) !== (c > level)) edges.push(node((y + 1) * width + x, x, y + 1, d, c, 1, 0));
      if ((a > level) !== (d > level)) edges.push(node(vertical + y * width + x, x, y, a, d, 0, 1));
      if (edges.length === 2) connect(edges[0]!, edges[1]!);
      else if (edges.length === 4) {
        if ((a - level) * (c - level) - (b - level) * (d - level) >= 0) {
          connect(edges[0]!, edges[1]!); connect(edges[2]!, edges[3]!);
        } else { connect(edges[0]!, edges[3]!); connect(edges[1]!, edges[2]!); }
      }
    }
    let part = 0;
    const publish = (coordinates: PressurePosition[]) => {
      if (coordinates.length > 1 && coordinates.some(p => p[0] !== coordinates[0]![0] || p[1] !== coordinates[0]![1])) {
        if (lines.length >= GLOBAL_PRESSURE_MAX_LINES) throw new Error('Global pressure geometry exceeds its line limit');
        positions += coordinates.length;
        lines.push({ id: `${level / 100}:${part++}`, pressureHpa: level / 100, coordinates });
      }
    };
    const trace = (start: number) => {
      let at = start, previous = -1, path: PressurePosition[] = [];
      const append = (point: PressurePosition) => {
        // A lone endpoint after a split is discarded unless another point
        // follows; it must not reject an output exactly at the position limit.
        if (path.length && positions + path.length >= GLOBAL_PRESSURE_MAX_POSITIONS) throw new Error('Global pressure geometry exceeds its position limit');
        path.push(point);
      };
      for (;;) {
        const current = nodes.get(at)!;
        if (current.a < 0) throw new Error('Ambiguous pressure contour topology');
        const point = current.point, last = path.at(-1);
        const seam = last && dateLineCrossing(last, point);
        if (seam) { append(seam.leaving); publish(path); path = []; append(seam.entering); }
        if (!path.length || point[0] !== path.at(-1)![0] || point[1] !== path.at(-1)![1]) append(point);
        if (path.length >= GLOBAL_PRESSURE_MAX_LINE_POSITIONS) { publish(path); path = []; append(point); }
        if (current.visited) { if (at !== start) throw new Error('Intersecting pressure contours'); break; }
        current.visited = true;
        const next = current.a === previous ? current.b : current.a;
        if (next < 0) break;
        previous = at; at = next;
      }
      publish(path);
    };
    for (const [id, node] of nodes) if (node.b < 0 && !node.visited) trace(id);
    for (const [id, node] of nodes) if (!node.visited) trace(id);
  }
  return lines;
}
