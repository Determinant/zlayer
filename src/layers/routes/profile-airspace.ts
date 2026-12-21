import { distanceNm } from '@zlayer/domain';
import { project } from '../../core/geo/route-corridor';
import type { TerrainProfile, TerrainProfilePath } from '../terrain/public';
import type { AirspaceBounds, AirspaceLimit, AirspacePoint, AirspaceVolume } from '@zlayer/contracts';
import type { TfrDisplayArea } from '../notams/public';

export type ProfileAirspace = Omit<AirspaceVolume, 'kind'> & { kind: AirspaceVolume['kind'] | 'TFR' };
export type AirspaceDetails = Omit<ProfileAirspace, 'rings'> & { tfr?: Omit<TfrDisplayArea, 'geometry'> };
export type AirspaceCrossing = { volume: AirspaceDetails; startNm: number; endNm: number };
export type AirspaceSlice = AirspaceCrossing & { floorFt: number; ceilingFt: number; approximate: boolean };
type Segment = { a: AirspacePoint; b: AirspacePoint; startNm: number; endNm: number };
const wrap = (x: number, reference: number) => x + 360 * Math.round((reference - x) / 360);
const epsilon = 1e-9;
const classPriority = { B: 3, C: 2, D: 1, SUA: 0, TFR: 0 };

/** Only geometry and altitude enter the worker; clock/source details stay with the view. */
export function profileTfrVolumes(areas: readonly TfrDisplayArea[], paths: TerrainProfilePath[]): ProfileAirspace[] {
  const route = profileAirspaceBounds(paths);
  if (!route.length) return [];
  return areas.flatMap(area => {
    if (!area.geometry) return [];
    const bounds: AirspaceBounds = [Infinity, Infinity, -Infinity, -Infinity];
    for (const ring of area.geometry.coordinates) for (const [x, y] of ring) {
      bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], y);
    }
    // Keep national geometry out of route workers; wrapped bounds retain date-line areas.
    if (!route.some(box => [-360, 0, 360].some(shift => bounds[0] + shift <= box[2] && bounds[2] + shift >= box[0] &&
      bounds[1] <= box[3] && bounds[3] >= box[1]))) return [];
    return [{ id: `TFR:${area.id}`, kind: 'TFR', name: `TFR ${area.noticeId} · ${area.title}`, type: area.type,
      sector: area.name, rings: area.geometry.coordinates, bounds, floor: area.floor, ceiling: area.ceiling,
      schedule: '', remarks: '', exclusion: false, attributes: {} }];
  });
}

/** Apply 14 CFR 71.9 after resolving altitude references. SUA and TFR remain independent. */
export function profileAirspacePrecedence(slices: AirspaceSlice[]): AirspaceSlice[] {
  const higherClasses = {
    C: slices.filter(s => s.volume.kind === 'B'),
    D: slices.filter(s => s.volume.kind === 'B' || s.volume.kind === 'C'),
  };
  return slices.flatMap(slice => {
    const kind = slice.volume.kind;
    if (kind !== 'C' && kind !== 'D') return [slice];
    let pieces = [slice];
    for (const mask of higherClasses[kind]) {
      if (mask.endNm <= slice.startNm || mask.startNm >= slice.endNm) continue;
      pieces = pieces.flatMap(piece => {
        const startNm = Math.max(piece.startNm, mask.startNm), endNm = Math.min(piece.endNm, mask.endNm);
        const floorFt = Math.max(piece.floorFt, mask.floorFt), ceilingFt = Math.min(piece.ceilingFt, mask.ceilingFt);
        if (endNm <= startNm || ceilingFt <= floorFt) return [piece];
        const remaining: AirspaceSlice[] = [];
        if (piece.startNm < startNm) remaining.push({ ...piece, endNm: startNm });
        if (piece.endNm > endNm) remaining.push({ ...piece, startNm: endNm });
        const approximate = piece.approximate || mask.approximate;
        if (piece.floorFt < floorFt) remaining.push({ ...piece, startNm, endNm, ceilingFt: floorFt, approximate });
        if (piece.ceilingFt > ceilingFt) remaining.push({ ...piece, startNm, endNm, floorFt: ceilingFt, approximate });
        return remaining;
      });
      if (!pieces.length) break;
    }
    return pieces;
  }).sort((a, b) => a.startNm - b.startNm || a.floorFt - b.floorFt || a.endNm - b.endNm ||
    b.ceilingFt - a.ceilingFt || a.volume.id.localeCompare(b.volume.id));
}

/** A shared boundary selects the higher class, while retaining independent SUA/TFR. */
export function profileAirspaceAt(slices: AirspaceSlice[], nm: number, ft: number): string[] {
  const hits = slices.filter(s => nm >= s.startNm && nm <= s.endNm && ft >= s.floorFt && ft <= s.ceilingFt);
  const priority = Math.max(0, ...hits.map(s => classPriority[s.volume.kind]));
  return [...new Set(hits.filter(s => !classPriority[s.volume.kind] || classPriority[s.volume.kind] === priority).map(s => s.volume.id))];
}

/** Join sampled slabs for outlining, retaining gaps and each source volume's identity. */
export function profileAirspaceRuns(slices: AirspaceSlice[]): AirspaceSlice[][] {
  const runs: AirspaceSlice[][] = [], latest = new Map<string, AirspaceSlice[][]>();
  for (const slice of slices) {
    const active = (latest.get(slice.volume.id) ?? []).filter(run => run.at(-1)!.endNm >= slice.startNm - epsilon);
    const run = active.find(run => {
      const previous = run.at(-1)!;
      return Math.abs(previous.endNm - slice.startNm) < epsilon &&
        Math.max(previous.floorFt, slice.floorFt) < Math.min(previous.ceilingFt, slice.ceilingFt);
    });
    if (run) run.push(slice);
    else { const next = [slice]; runs.push(next); active.push(next); }
    latest.set(slice.volume.id, active);
  }
  return runs;
}

/** Use the same polyline and length allocation as the profile and terrain query. */
function segments(paths: TerrainProfilePath[]): Segment[] {
  return paths.flatMap(path => {
    const lengths = path.coordinates.slice(1).map((b, i) => distanceNm(path.coordinates[i]!, b));
    const total = lengths.reduce((sum, value) => sum + value, 0);
    let travelled = 0;
    return lengths.flatMap((length, i) => {
      const startNm = path.startNm + travelled / total * path.distanceNm;
      travelled += length;
      const a = path.coordinates[i]!, b = path.coordinates[i + 1]!;
      return length > epsilon && path.distanceNm > 0 ? [{ a, b: [wrap(b[0], a[0]), b[1]] as AirspacePoint,
        startNm, endNm: path.startNm + travelled / total * path.distanceNm }] : [];
    });
  });
}

export function profileAirspaceBounds(paths: TerrainProfilePath[]): AirspaceBounds[] {
  return segments(paths).flatMap(piece => {
    let west = Math.min(piece.a[0], piece.b[0]) - .001, east = Math.max(piece.a[0], piece.b[0]) + .001;
    const south = Math.max(-90, Math.min(piece.a[1], piece.b[1]) - .001);
    const north = Math.min(90, Math.max(piece.a[1], piece.b[1]) + .001);
    while (west < -180) { west += 360; east += 360; }
    while (west >= 180) { west -= 360; east -= 360; }
    return east <= 180 ? [[west, south, east, north] as AirspaceBounds]
      : [[west, south, 180, north], [-180, south, east - 360, north]] as AirspaceBounds[];
  });
}

function unwrapRings(rings: AirspacePoint[][], reference: number): AirspacePoint[][] {
  reference = wrap(rings[0]![0]![0], reference);
  return rings.map(ring => {
    let previous = wrap(ring[0]![0], reference);
    return ring.map(p => { previous = wrap(p[0], previous); return [previous, -360 * project(p)[1]]; });
  });
}

/** Pair crossings of the infinite line before clipping to the route segment.
 * Even/odd parity across all rings preserves holes and disconnected islands. */
function coveredSpans({ a, b }: Segment, rings: AirspacePoint[][]) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy;
  const hits: number[] = [], spans: [number, number][] = [];
  if (!length2) return spans;
  const tolerance = 1e-11 * Math.sqrt(length2); // Perpendicular tolerance in projected degrees.
  const side = (p: AirspacePoint) => {
    const cross = dx * (p[1] - a[1]) - dy * (p[0] - a[0]);
    return Math.abs(cross) <= tolerance ? 0 : cross;
  };
  const fraction = (p: AirspacePoint) => ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2;
  for (const ring of rings) {
    let before = side(ring[0]!);
    for (let i = 1; i < ring.length; i++) {
      const p = ring[i - 1]!, q = ring[i]!, after = side(q);
      if (before === 0 && after === 0) {
        // Show travel along either boundary, including the rim of a hole.
        const u = fraction(p), v = fraction(q);
        spans.push([Math.min(u, v), Math.max(u, v)]);
      } else if ((before > 0) !== (after > 0)) {
        // Count a shared vertex once for a crossing, twice or never for a tangent.
        const u = fraction(p), v = fraction(q);
        hits.push(after === 0 ? v : u + (v - u) * (before / (before - after)));
      }
      before = after;
    }
  }
  hits.sort((x, y) => x - y);
  const hasBoundary = spans.length > 0;
  for (let i = 1; i < hits.length; i += 2) spans.push([hits[i - 1]!, hits[i]!]);
  if (hasBoundary) spans.sort((x, y) => x[0] - y[0]);
  return spans;
}

export function profileAirspaceCrossings(paths: TerrainProfilePath[], volumes: ProfileAirspace[]): AirspaceCrossing[] {
  const route = segments(paths).map(s => ({ ...s, a: [s.a[0], -360 * project(s.a)[1]] as AirspacePoint,
    b: [s.b[0], -360 * project(s.b)[1]] as AirspacePoint })), result: AirspaceCrossing[] = [];
  if (!route.length) return result;
  for (const volume of volumes) {
    const { rings: geometry, ...details } = volume;
    const rings = unwrapRings(geometry, route[0]!.a[0]);
    let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
    for (const ring of rings) for (const p of ring) {
      west = Math.min(west, p[0]); east = Math.max(east, p[0]); south = Math.min(south, p[1]); north = Math.max(north, p[1]);
    }
    let last: AirspaceCrossing | undefined;
    for (const original of route) {
      const shift = wrap((original.a[0] + original.b[0]) / 2, (west + east) / 2) - (original.a[0] + original.b[0]) / 2;
      const segment: Segment = { ...original, a: [original.a[0] + shift, original.a[1]], b: [original.b[0] + shift, original.b[1]] };
      if (Math.max(segment.a[0], segment.b[0]) < west || Math.min(segment.a[0], segment.b[0]) > east ||
          Math.max(segment.a[1], segment.b[1]) < south || Math.min(segment.a[1], segment.b[1]) > north) continue;
      for (const [left, right] of coveredSpans(segment, rings)) {
        const from = Math.max(0, left), to = Math.min(1, right);
        if (to - from <= epsilon) continue;
        const startNm = segment.startNm + (segment.endNm - segment.startNm) * from;
        const endNm = segment.startNm + (segment.endNm - segment.startNm) * to;
        if (last && startNm <= last.endNm + 1e-7) last.endNm = Math.max(last.endNm, endNm);
        else { last = { volume: details, startNm, endNm }; result.push(last); }
      }
    }
  }
  return result.sort((a, b) => a.startNm - b.startNm || b.endNm - a.endNm);
}

function altitudeFt(limit: AirspaceLimit, ground: number | null, surface?: number): number | null {
  switch (limit.reference) {
    case 'UNL': return Infinity;
    case 'FL': return limit.value * 100;
    case 'MSL': return limit.value;
    case 'AGL': return ground !== null ? ground + limit.value : limit.value === 0 ? surface ?? null : null;
  }
}

/** AGL uses only complete centerline terrain, never the outer corridor maximum. */
export function profileAirspaceSlices(crossings: AirspaceCrossing[], terrain: TerrainProfile | undefined, low: number) {
  const slices: AirspaceSlice[] = [], unresolved = new Set<string>();
  const bins = terrain?.bins ?? [];
  for (const crossing of crossings) {
    const { id, floor, ceiling } = crossing.volume;
    if (!floor || !ceiling || floor.reference === 'UNL' ||
        (floor.reference === ceiling.reference && ceiling.value <= floor.value)) {
      unresolved.add(id);
      continue;
    }
    const needsGround = floor.reference === 'AGL' || ceiling.reference === 'AGL';
    const append = (startNm: number, endNm: number, ground: number | null) => {
      if (endNm - startNm < epsilon) return;
      const floorFt = altitudeFt(floor, ground, low), ceilingFt = altitudeFt(ceiling, ground);
      if (floorFt === null || ceilingFt === null) { unresolved.add(id); return; }
      // A valid AGL floor can rise above a fixed ceiling over high terrain.
      if (ceilingFt <= floorFt) { if (!needsGround) unresolved.add(id); return; }
      const last = slices.at(-1);
      if (last && last.volume.id === id && last.endNm === startNm && last.floorFt === floorFt && last.ceilingFt === ceilingFt) last.endNm = endNm;
      else slices.push({ ...crossing, startNm, endNm, floorFt, ceilingFt,
        approximate: needsGround || floor.reference === 'FL' || ceiling.reference === 'FL' });
    };
    let cursor = crossing.startNm;
    if (needsGround) {
      // Bins are ordered and disjoint. Seek once, then visit only overlaps.
      let left = 0, right = bins.length;
      while (left < right) {
        const mid = (left + right) >>> 1;
        if (bins[mid]!.endNm <= cursor) left = mid + 1;
        else right = mid;
      }
      for (let i = left; i < bins.length && cursor < crossing.endNm; i++) {
        const bin = bins[i]!;
        if (bin.startNm >= crossing.endNm) break;
        if (cursor < bin.startNm) append(cursor, bin.startNm, null);
        const endNm = Math.min(bin.endNm, crossing.endNm);
        append(Math.max(cursor, bin.startNm), endNm, bin.centerline.complete ? bin.centerline.elevationFt : null);
        cursor = endNm;
      }
    }
    append(cursor, crossing.endNm, null);
  }
  return { slices, unresolved: unresolved.size };
}
