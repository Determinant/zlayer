import { distanceNm } from '@zlayer/domain';
import type { ElevationReader } from '../../core/terrain/elevation';
import { project, nmPerWorldUnit, type Segment, type Tile } from './geometry';
import type { TerrainProfileBin, TerrainProfileElevation, TerrainProfileQuery } from './public';

type Piece = { segment: Segment; firstBin: number; lastBin: number; start: number; end: number;
  previous?: Segment; next?: Segment };
type RasterPiece = { piece: Piece; ax: number; ay: number; bx: number; by: number;
  ux: number; uy: number; length: number; padding: number };
type Span = { piece: RasterPiece; y: number; left: number; right: number };
const MAX_VISITS = 8_000_000;

/** Remove redundant straight subdivisions, including leg boundaries, without
 * changing turns, gaps, reversals or the geometry-to-distance mapping. */
function appendPiece(pieces: Piece[], piece: Piece): void {
  const previous = pieces.at(-1);
  if (previous && Math.abs(previous.end - piece.start) < 1e-7) {
    const a = previous.segment[1], b = piece.segment[0], wrap = Math.round(a[0] - b[0]);
    if (Math.abs(a[0] - b[0] - wrap) < 1e-12 && Math.abs(a[1] - b[1]) < 1e-12) {
      piece.segment.forEach(point => { point[0] += wrap; });
      const dx = a[0] - previous.segment[0][0], dy = a[1] - previous.segment[0][1];
      const ex = piece.segment[1][0] - a[0], ey = piece.segment[1][1] - a[1];
      const length = Math.hypot(dx, dy), nextLength = Math.hypot(ex, ey);
      const joinNm = previous.start + (piece.end - previous.start) * length / (length + nextLength);
      if (dx * ex + dy * ey > 0 && Math.abs(dx * ey - dy * ex) <= 1e-12 * length &&
        Math.abs(joinNm - piece.start) < 1e-7) {
        previous.segment[1] = piece.segment[1]; previous.end = piece.end; previous.lastBin = piece.lastBin;
        return;
      }
      previous.next = piece.segment; piece.previous = previous.segment;
    }
  }
  pieces.push(piece);
}

function firstIntersectingBin(bins: TerrainProfileBin[], piece: Piece, distance: number): number {
  let low = piece.firstBin, high = piece.lastBin;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (bins[middle]!.endNm <= distance) low = middle + 1;
    else high = middle;
  }
  return low;
}

function raster(piece: Piece, size: number): RasterPiece {
  const [[ax, ay], [bx, by]] = piece.segment.map(p => [p[0] * size, p[1] * size]) as Segment;
  const length = Math.hypot(bx - ax, by - ay), ux = (bx - ax) / length, uy = (by - ay) / length;
  return { piece, ax, ay, bx, by, ux, uy, length, padding: (Math.abs(ux) + Math.abs(uy)) / 2 };
}

/** Row bounds around the segment, not a square around every distance bin. */
function rows(p: RasterPiece, size: number, width: number, visit: (span: Span) => boolean): boolean {
  // Use the furthest latitude in the corridor for conservative admission bounds.
  const scale = Math.min(nmPerWorldUnit(p.ay / size), nmPerWorldUnit(p.by / size));
  const margin = width / scale;
  const radius = width / Math.min(nmPerWorldUnit(p.ay / size - margin), nmPerWorldUnit(p.by / size + margin),
    nmPerWorldUnit(p.ay / size + margin), nmPerWorldUnit(p.by / size - margin)) * size + Math.SQRT1_2;
  const top = Math.max(0, Math.floor(Math.min(p.ay, p.by) - radius));
  const bottom = Math.min(size - 1, Math.floor(Math.max(p.ay, p.by) + radius));
  const dy = p.by - p.ay, dx = p.bx - p.ax;
  for (let y = top; y <= bottom; y++) {
    const a = dy ? (y + .5 - radius - p.ay) / dy : 0, b = dy ? (y + .5 + radius - p.ay) / dy : 1;
    const from = Math.max(0, Math.min(a, b)), to = Math.min(1, Math.max(a, b));
    if (from > to) continue;
    const x1 = p.ax + from * dx, x2 = p.ax + to * dx;
    if (!visit({ piece: p, y, left: Math.floor(Math.min(x1, x2) - radius), right: Math.floor(Math.max(x1, x2) + radius) })) return false;
  }
  return true;
}

/** Exact square-cell/segment distance in pixels. The quick strip case covers
 * almost all corridor cells; endpoint/corner checks retain the real footprint. */
function cellDistance(p: RasterPiece, x: number, y: number, along: number, lateral: number): number {
  if (along >= p.padding && along <= p.length - p.padding) return Math.max(0, Math.abs(lateral) - p.padding);
  let enter = 0, exit = 1;
  for (const [origin, delta, center] of [[p.ax, p.bx - p.ax, x], [p.ay, p.by - p.ay, y]]) {
    if (delta === 0) { if (Math.abs(origin! - center!) > .5) { exit = -1; break; } }
    else {
      const a = (center! - .5 - origin!) / delta!, b = (center! + .5 - origin!) / delta!;
      enter = Math.max(enter, Math.min(a, b)); exit = Math.min(exit, Math.max(a, b));
    }
  }
  if (enter <= exit) return 0;
  let distance = Math.min(Math.hypot(Math.max(0, Math.abs(p.ax - x) - .5), Math.max(0, Math.abs(p.ay - y) - .5)),
    Math.hypot(Math.max(0, Math.abs(p.bx - x) - .5), Math.max(0, Math.abs(p.by - y) - .5)));
  for (const dx of [-.5, .5]) for (const dy of [-.5, .5]) {
    const t = Math.max(0, Math.min(p.length, along + dx * p.ux + dy * p.uy));
    distance = Math.min(distance, Math.hypot(x + dx - p.ax - t * p.ux, y + dy - p.ay - t * p.uy));
  }
  return distance;
}

function beyondJoin(segment: Segment | undefined, x: number, y: number, size: number, start: boolean): boolean {
  if (!segment) return false;
  const [[ax, ay], [bx, by]] = segment, dx = bx - ax, dy = by - ay, length = Math.hypot(dx, dy);
  // Keep the round join sector only where the adjacent segment's strip does not
  // already own these cells. Straight subdivisions must not smear peaks backward.
  const offset = Math.round(x / size - (ax + bx) / 2);
  const along = ((x / size - ax - offset) * dx + (y / size - ay) * dy) / length;
  const padding = (Math.abs(dx) + Math.abs(dy)) / length / size / 2;
  return start ? along < length - padding : along > padding;
}

/** Bins contain maxima of intersecting DEM cell footprints, never averages.
 * Each source tile is read once per query, shared by all bins and three widths. */
export async function sampleTerrainProfile(query: TerrainProfileQuery, read: ElevationReader, signal: AbortSignal): Promise<TerrainProfileBin[]> {
  signal.throwIfAborted();
  if (!Number.isInteger(query.halfWidthNm) || query.halfWidthNm < 1 || query.halfWidthNm > 8 || query.paths.length > 2000) {
    throw new Error('Invalid terrain profile corridor');
  }
  const total = query.paths.reduce((sum, path) => sum + path.distanceNm, 0);
  if (!Number.isFinite(total) || total < 0) throw new Error('Invalid terrain profile distance');
  const step = Math.max(.25, total / 480), bins: TerrainProfileBin[] = [], pieces: Piece[] = [];
  let segments = 0;
  for (const path of query.paths) {
    if (!Number.isFinite(path.startNm) || path.startNm < 0 || !Number.isFinite(path.distanceNm) || path.distanceNm < 0 ||
      path.coordinates.length > 10000 || path.coordinates.some(p => p.length !== 2 || !p.every(Number.isFinite) || Math.abs(p[1]) > 85)) {
      throw new Error('Terrain profile geometry is unavailable');
    }
    segments += Math.max(0, path.coordinates.length - 1);
    if (segments > 10000) throw new Error('Route is too large for a terrain profile');
    if (!path.distanceNm || path.coordinates.length < 2) continue;
    const lengths = path.coordinates.slice(1).map((p, i) => distanceNm(path.coordinates[i]!, p));
    const length = lengths.reduce((a, b) => a + b, 0);
    if (!length) continue;
    const count = Math.max(1, Math.ceil(path.distanceNm / step));
    const pathBins = Array.from({ length: count }, (_, i): TerrainProfileBin => ({ pathId: path.id,
      startNm: path.startNm + path.distanceNm * i / count, endNm: path.startNm + path.distanceNm * (i + 1) / count,
      elevationFt: null, complete: true, inner25: { elevationFt: null, complete: true }, inner50: { elevationFt: null, complete: true },
      centerline: { elevationFt: null, complete: true } }));
    const firstBin = bins.length, lastBin = firstBin + pathBins.length - 1;
    bins.push(...pathBins);
    let travelled = 0;
    for (let i = 0; i < lengths.length; i++) {
      const part = lengths[i]! / length * path.distanceNm;
      if (!part) continue;
      const a = project(path.coordinates[i]!), b = project(path.coordinates[i + 1]!);
      b[0] += Math.round(a[0] - b[0]);
      if (a[0] === b[0] && a[1] === b[1]) { travelled += part; continue; }
      appendPiece(pieces, { segment: [a, b], firstBin, lastBin,
        start: path.startNm + travelled, end: path.startNm + travelled + part });
      travelled += part;
    }
  }
  // Stable resolution across slider changes, now budgeted by segment strips
  // instead of repeatedly charging overlapping squares around every bin.
  let zoom = 13;
  const fits = (z: number) => {
    let visits = 0;
    return pieces.every(p => rows(raster(p, 256 * 2 ** z), 256 * 2 ** z, 8,
      span => (visits += span.right - span.left + 1) <= MAX_VISITS));
  };
  while (zoom > 5 && !fits(zoom)) zoom--;
  if (!fits(zoom)) throw new Error('Route is too large for a terrain profile');
  const size = 256 * 2 ** zoom, tileCount = 2 ** zoom;
  const tasks = new Map<string, { tile: Tile; spans: Span[] }>();
  for (const piece of pieces) rows(raster(piece, size), size, query.halfWidthNm, span => {
    const ty = Math.floor(span.y / 256);
    for (let tx = Math.floor(span.left / 256); tx <= Math.floor(span.right / 256); tx++) {
      const x = ((tx % tileCount) + tileCount) % tileCount, key = `${x}/${ty}`;
      let task = tasks.get(key);
      if (!task) { task = { tile: { z: zoom, x, y: ty }, spans: [] }; tasks.set(key, task); }
      task.spans.push({ ...span, left: Math.max(span.left, tx * 256), right: Math.min(span.right, (tx + 1) * 256 - 1) });
    }
    return true;
  });
  const iterator = tasks.values();
  const include = (band: TerrainProfileElevation, height: number | undefined) => {
    if (height === undefined || !Number.isFinite(height)) band.complete = false;
    else band.elevationFt = Math.max(band.elevationFt ?? -Infinity, height);
  };
  await Promise.all(Array.from({ length: Math.min(4, tasks.size) }, async () => {
    let yielded = performance.now();
    for (let task = iterator.next(); !task.done; task = iterator.next()) {
      signal.throwIfAborted();
      const { tile, spans } = task.value;
      let values: Float32Array | undefined;
      try { values = await read(tile, signal); } catch { signal.throwIfAborted(); }
      for (const { piece: p, y, left, right } of spans) {
        const scale = nmPerWorldUnit((y + .5) / size) / size;
        for (let x = left; x <= right; x++) {
          const cx = x + .5, cy = y + .5, dx = cx - p.ax, dy = cy - p.ay;
          const along = dx * p.ux + dy * p.uy, lateral = -dx * p.uy + dy * p.ux;
          if (Math.abs(lateral) > query.halfWidthNm / scale + p.padding) continue;
          if (along < -p.padding && beyondJoin(p.piece.previous, cx, cy, size, true) ||
            along > p.length + p.padding && beyondJoin(p.piece.next, cx, cy, size, false)) continue;
          const separation = cellDistance(p, cx, cy, along, lateral) * scale;
          if (separation > query.halfWidthNm) continue;
          const start = p.piece.start + Math.max(0, Math.min(1, (along - p.padding) / p.length)) * (p.piece.end - p.piece.start);
          const end = p.piece.start + Math.max(0, Math.min(1, (along + p.padding) / p.length)) * (p.piece.end - p.piece.start);
          const first = firstIntersectingBin(bins, p.piece, start);
          const height = values?.[(y % 256) * 256 + ((x % 256) + 256) % 256];
          for (let i = first; i <= p.piece.lastBin && bins[i]!.startNm <= end; i++) {
            const bin = bins[i]!;
            include(bin, height);
            if (separation <= query.halfWidthNm * .5) include(bin.inner50, height);
            if (separation <= query.halfWidthNm * .25) include(bin.inner25, height);
            if (separation === 0) include(bin.centerline, height);
          }
        }
        if (performance.now() - yielded > 8) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal.throwIfAborted(); yielded = performance.now(); }
      }
    }
  }));
  signal.throwIfAborted();
  return bins.map(bin => ({ ...bin, complete: bin.complete && bin.elevationFt !== null,
    inner25: { ...bin.inner25, complete: bin.inner25.complete && bin.inner25.elevationFt !== null },
    inner50: { ...bin.inner50, complete: bin.inner50.complete && bin.inner50.elevationFt !== null },
    centerline: { ...bin.centerline, complete: bin.centerline.complete && bin.centerline.elevationFt !== null } }));
}
