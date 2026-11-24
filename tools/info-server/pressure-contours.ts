import type { PressureLine, PressurePosition } from '@zlayer/contracts';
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
  const vertical = width * height;
  for (let level = Math.ceil(minimum / 400) * 400; level < maximum; level += 400) {
    type Node = { point: PressurePosition; adjacent: number[] };
    const nodes = new Map<number, Node>();
    const node = (id: number, x: number, y: number, a: number, b: number, dx: number, dy: number) => {
      if (!nodes.has(id)) {
        const f = (level - a) / (b - a);
        nodes.set(id, { point: [wrapLongitude((x + dx * f) * 360 / width), 90 - (y + dy * f) * 180 / (height - 1)], adjacent: [] });
      }
      return id;
    };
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
      const connect = (a: number, b: number) => { nodes.get(a)!.adjacent.push(b); nodes.get(b)!.adjacent.push(a); };
      if (edges.length === 2) connect(edges[0]!, edges[1]!);
      else if (edges.length === 4) {
        if ((a - level) * (c - level) - (b - level) * (d - level) >= 0) {
          connect(edges[0]!, edges[1]!); connect(edges[2]!, edges[3]!);
        } else { connect(edges[0]!, edges[3]!); connect(edges[1]!, edges[2]!); }
      }
    }
    const visited = new Set<number>();
    let part = 0;
    const publish = (coordinates: PressurePosition[]) => {
      if (coordinates.length > 1 && coordinates.some(p => p[0] !== coordinates[0]![0] || p[1] !== coordinates[0]![1]))
        lines.push({ id: `${level / 100}:${part++}`, pressureHpa: level / 100, coordinates });
    };
    const trace = (start: number) => {
      let at = start, previous = -1, path: PressurePosition[] = [];
      for (;;) {
        const current = nodes.get(at)!;
        if (!current.adjacent.length || current.adjacent.length > 2) throw new Error('Ambiguous pressure contour topology');
        const point = current.point, last = path.at(-1);
        const seam = last && dateLineCrossing(last, point);
        if (seam) { path.push(seam.leaving); publish(path); path = [seam.entering]; }
        if (!path.length || point[0] !== path.at(-1)![0] || point[1] !== path.at(-1)![1]) path.push(point);
        if (path.length >= 10000) { publish(path); path = [point]; }
        if (visited.has(at)) { if (at !== start) throw new Error('Intersecting pressure contours'); break; }
        visited.add(at);
        const next = current.adjacent.find(id => id !== previous);
        if (next === undefined) break;
        previous = at; at = next;
      }
      publish(path);
    };
    for (const [id, node] of nodes) if (node.adjacent.length === 1 && !visited.has(id)) trace(id);
    for (const id of nodes.keys()) if (!visited.has(id)) trace(id);
  }
  return lines;
}
