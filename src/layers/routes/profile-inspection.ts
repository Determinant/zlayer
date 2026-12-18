import { distanceNm, profileAltitudeAt, type FlightProfile } from '@zlayer/domain';
import type { PointGeometry } from '@zlayer/contracts';
import type { TerrainProfile } from '../terrain/public';

type Coordinate = PointGeometry['coordinates'];
/** Changes of vertical phase, including those at a shared fix. */
export function profileTransitions(profile: FlightProfile) {
  const marks: { distanceNm: number; altitudeFt: number; label: string }[] = [];
  let previous: number | undefined, end: number | undefined;
  for (const { path } of profile.legs) {
    if (!path.length || path[0]!.distanceNm !== end) previous = undefined;
    for (let i = 1; i < path.length; i++) {
      const start = path[i - 1]!, next = path[i]!;
      if (next.distanceNm - start.distanceNm < 1e-8) continue;
      const delta = next.altitudeFt - start.altitudeFt;
      const phase = Math.abs(delta) < 1e-6 ? 0 : Math.sign(delta);
      if (previous === 1 && phase !== 1 || previous === 0 && phase === -1)
        marks.push({ ...start, label: phase === 0 ? 'TOC' : previous === 0 ? 'TOD' : 'TOC/TOD' });
      previous = phase;
    }
    end = path.at(-1)?.distanceNm;
  }
  return marks;
}

export type ProfileFocus = (coordinate: Coordinate | undefined) => void;
export type ProfileInspection = {
  distanceNm: number; coordinate: Coordinate; altitudeFt: number | null; terrainFt: number | null;
  estimated: boolean;
  bands: { percent: 100 | 50 | 25; clearanceFt: number | null; complete: boolean }[];
};

/** Shared boundaries belong to the incoming interval; gaps never borrow a neighbor. */
function atDistance<T extends { startNm: number; endNm: number }>(items: readonly T[], nm: number): T | undefined {
  let low = 0, high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (items[middle]!.endNm < nm) low = middle + 1;
    else high = middle;
  }
  const item = items[low];
  return item && item.startNm <= nm ? item : undefined;
}

/** Index geometry once; pointer updates read the existing flight and terrain data.
 * Position follows the displayed Mercator polyline, including turns and holds. */
export function createProfileInspector(profile: FlightProfile) {
  const legs = profile.legs.filter(leg => leg.endNm > leg.startNm).map(leg => {
    const lengths = leg.coordinates.slice(1).map((point, i) => distanceNm(leg.coordinates[i]!, point));
    const length = lengths.reduce((sum, value) => sum + value, 0);
    let travelled = 0;
    const segments = lengths.map((distance, i) => {
      const startNm = leg.startNm + travelled / length * (leg.endNm - leg.startNm);
      travelled += distance;
      return { startNm, endNm: leg.startNm + travelled / length * (leg.endNm - leg.startNm),
        from: leg.coordinates[i]!, to: leg.coordinates[i + 1]! };
    }).filter(segment => segment.endNm > segment.startNm);
    return { ...leg, segments };
  });
  return (nm: number, terrain?: TerrainProfile): ProfileInspection | undefined => {
    if (!Number.isFinite(nm)) return;
    const leg = atDistance(legs, nm), segment = leg && atDistance(leg.segments, nm);
    if (!leg || !segment) return;
    const fraction = (nm - segment.startNm) / (segment.endNm - segment.startNm);
    const [a, b] = [segment.from, segment.to], radians = Math.PI / 180;
    const mercator = (lat: number) => Math.log(Math.tan(Math.PI / 4 + Math.max(-85.051129, Math.min(85.051129, lat)) * radians / 2));
    const lon = a[0] + (((b[0] - a[0] + 540) % 360) - 180) * fraction;
    const coordinate: Coordinate = [((lon + 540) % 360) - 180,
      (2 * Math.atan(Math.exp(mercator(a[1]) + (mercator(b[1]) - mercator(a[1])) * fraction)) - Math.PI / 2) / radians];
    const altitudeFt = profileAltitudeAt(leg.path, nm);
    const bin = terrain && atDistance(terrain.bins, nm);
    return { distanceNm: nm, coordinate, altitudeFt, terrainFt: bin?.inner25.elevationFt ?? null, estimated: leg.estimated,
      bands: ([100, 50, 25] as const).map(percent => {
        const sample = percent === 100 ? bin : percent === 50 ? bin?.inner50 : bin?.inner25;
        return { percent, complete: sample?.complete ?? false,
          clearanceFt: altitudeFt !== null && sample?.elevationFt != null ? altitudeFt - sample.elevationFt : null };
      }) };
  };
}
