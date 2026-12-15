import { distanceNm } from '@zlayer/domain';
import { project } from '../../core/geo/route-corridor';
import type { TerrainProfile, TerrainProfilePath } from '../terrain/public';
import type { AirspaceBounds, AirspacePoint, AirspaceVolume } from '@zlayer/contracts';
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
function inside(p: AirspacePoint, rings: AirspacePoint[][]): boolean {
  let contained = false;
  // Esri polygon rings include islands and holes. Even/odd membership handles both.
  for (const ring of rings) for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1]!, b = ring[i]!;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) contained = !contained;
  }
  return contained;
}
function intersections(segment: Segment, rings: AirspacePoint[][]): number[] {
  const values = [0, 1], [a, b] = [segment.a, segment.b], dx = b[0] - a[0], dy = b[1] - a[1];
  for (const ring of rings) for (let i = 1; i < ring.length; i++) {
    const c = ring[i - 1]!, d = ring[i]!, ex = d[0] - c[0], ey = d[1] - c[1];
    const cross = dx * ey - dy * ex;
    if (Math.abs(cross) < 1e-14) continue;
    const t = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / cross;
    const u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / cross;
    if (t > 0 && t < 1 && u >= 0 && u <= 1) values.push(t);
  }
  return values.sort((a, b) => a - b).filter((v, i, all) => !i || v - all[i - 1]! > epsilon);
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
      const cuts = intersections(segment, rings);
      for (let i = 1; i < cuts.length; i++) {
        const from = cuts[i - 1]!, to = cuts[i]!, mid = (from + to) / 2;
        if (!inside([segment.a[0] + (segment.b[0] - segment.a[0]) * mid, segment.a[1] + (segment.b[1] - segment.a[1]) * mid], rings)) continue;
        const startNm = segment.startNm + (segment.endNm - segment.startNm) * from;
        const endNm = segment.startNm + (segment.endNm - segment.startNm) * to;
        if (last && Math.abs(last.endNm - startNm) < 1e-7) last.endNm = endNm;
        else { last = { volume: details, startNm, endNm }; result.push(last); }
      }
    }
  }
  return result.sort((a, b) => a.startNm - b.startNm || b.endNm - a.endNm);
}

/** AGL uses only complete centerline terrain, never the outer corridor maximum. */
export function profileAirspaceSlices(crossings: AirspaceCrossing[], terrain: TerrainProfile | undefined, low: number) {
  const slices: AirspaceSlice[] = [], unresolved = new Set<string>();
  const bins = terrain?.bins ?? [];
  const groundAt = (nm: number) => {
    let left = 0, right = bins.length;
    while (left < right) { const mid = (left + right) >>> 1; if (bins[mid]!.endNm < nm) left = mid + 1; else right = mid; }
    const bin = bins[left];
    return bin && bin.startNm <= nm && bin.endNm >= nm && bin.centerline.complete ? bin.centerline.elevationFt : null;
  };
  for (const crossing of crossings) {
    const { floor, ceiling } = crossing.volume;
    if (!floor || !ceiling) { unresolved.add(crossing.volume.id); continue; }
    const needsGround = floor.reference === 'AGL' || ceiling.reference === 'AGL';
    const cuts = [crossing.startNm, crossing.endNm];
    if (needsGround) for (const bin of terrain?.bins ?? []) {
      if (bin.startNm > crossing.startNm && bin.startNm < crossing.endNm) cuts.push(bin.startNm);
      if (bin.endNm > crossing.startNm && bin.endNm < crossing.endNm) cuts.push(bin.endNm);
    }
    cuts.sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) {
      const startNm = cuts[i - 1]!, endNm = cuts[i]!;
      if (endNm - startNm < epsilon) continue;
      const ground = needsGround ? groundAt((startNm + endNm) / 2) : null;
      const altitude = (limit: NonNullable<typeof floor>, upper: boolean) => limit.reference === 'UNL' ? Infinity
        : limit.reference === 'FL' ? limit.value * 100
        : limit.reference === 'MSL' ? limit.value
        : ground != null ? ground + limit.value : !upper && limit.value === 0 ? low : null;
      const floorFt = altitude(floor, false), ceilingFt = altitude(ceiling, true);
      if (floorFt === null || ceilingFt === null) { unresolved.add(crossing.volume.id); continue; }
      if (ceilingFt <= floorFt) { if (!needsGround) unresolved.add(crossing.volume.id); continue; }
      const last = slices.at(-1);
      if (last && last.volume.id === crossing.volume.id && last.endNm === startNm && last.floorFt === floorFt && last.ceilingFt === ceilingFt) last.endNm = endNm;
      else slices.push({ ...crossing, startNm, endNm, floorFt, ceilingFt,
        approximate: needsGround || floor.reference === 'FL' || ceiling.reference === 'FL' });
    }
  }
  return { slices, unresolved: unresolved.size };
}
