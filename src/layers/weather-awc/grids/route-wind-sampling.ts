import type { FlightWindPoint, WindVector } from '@zlayer/domain';
import { GRID_BELOW_GROUND, GRID_OUTSIDE, type AwcGridManifest } from '@zlayer/contracts';
import { surfaceWindFrame, type ForecastManifest, type SourceFrame } from './native-source';
import { isGridSentinel } from './values';
import { windSeed } from './wind-levels';

export type WindStencil = readonly { cell: number; weight: number }[];
const mercator = (latitude: number) => Math.log(Math.tan(Math.PI / 4 + latitude * Math.PI / 360));

/** Bilinear weights at cell centers. Coverage edges use the nearest edge center. */
export function windStencil(grid: AwcGridManifest['grid'], [longitude, latitude]: readonly number[]): WindStencil {
  const { width, height, bounds: [west, south, east, north] } = grid;
  if (longitude === undefined || latitude === undefined || !Number.isFinite(longitude) || !Number.isFinite(latitude) ||
    longitude < west || longitude >= east || latitude <= south || latitude > north) return [];
  const x = Math.max(0, Math.min(width - 1, (longitude - west) / (east - west) * width - .5));
  const y = Math.max(0, Math.min(height - 1, (mercator(north) - mercator(latitude)) / (mercator(north) - mercator(south)) * height - .5));
  const left = Math.floor(x), top = Math.floor(y), dx = x - left, dy = y - top;
  return [{ cell: top * width + left, weight: (1 - dx) * (1 - dy) },
    { cell: top * width + Math.min(width - 1, left + 1), weight: dx * (1 - dy) },
    { cell: Math.min(height - 1, top + 1) * width + left, weight: (1 - dx) * dy },
    { cell: Math.min(height - 1, top + 1) * width + Math.min(width - 1, left + 1), weight: dx * dy }].filter(p => p.weight > 1e-12);
}

/** Interpolate complete vectors; masked neighboring cells do not erase usable wind. */
export function blendWind(samples: readonly (WindVector | null)[], stencil: WindStencil): WindVector | null {
  let eastKt = 0, northKt = 0, total = 0;
  for (const { cell, weight } of stencil) {
    const sample = samples[cell];
    if (!sample) continue;
    eastKt += sample.eastKt * weight; northKt += sample.northKt * weight; total += weight;
  }
  return total ? { eastKt: eastKt / total, northKt: northKt / total } : null;
}

function validWindColumn(point: ArrayLike<number>): boolean {
  if (point.length < 3) return false;
  for (let i = 0; i < 3; i++) if (!Number.isFinite(point[i]) || isGridSentinel(point[i]!)) return false;
  return true;
}
/** Heights, not ISA pressure altitudes, determine the MSL bracket. */
export function windAtHeight(altitude: number, first: ArrayLike<number>, second?: ArrayLike<number>): WindVector | null {
  if (validWindColumn(first) && Math.abs(altitude - first[0]!) < 1e-5) return { eastKt: first[1]!, northKt: first[2]! };
  if (!second || !validWindColumn(first) || !validWindColumn(second) || second[0]! <= first[0]! || altitude < first[0]! || altitude > second[0]!) return null;
  const fraction = (altitude - first[0]!) / (second[0]! - first[0]!);
  return { eastKt: first[1]! + fraction * (second[1]! - first[1]!), northKt: first[2]! + fraction * (second[2]! - first[2]!) };
}

type ColumnPoint = Pick<FlightWindPoint, 'altitudeFt' | 'time'> & { column: number };

/** Resolve altitude/time at each surrounding cell before interpolating position.
 * Stencils index compact, deduplicated source columns rather than full grids. */
export async function sampleRouteWindGrid(manifest: ForecastManifest, points: readonly FlightWindPoint[], stencils: readonly WindStencil[],
  terrain: Float32Array | undefined, load: (frame: SourceFrame, signal: AbortSignal) => Promise<Float32Array>, signal: AbortSignal): Promise<(WindVector | null)[]> {
  const queries: ColumnPoint[] = [];
  const locations = points.map((point, i) => stencils[i]!.map(({ cell: column, weight }) => {
    const cell = queries.length;
    queries.push({ altitudeFt: point.altitudeFt, time: point.time, column });
    return { cell, weight };
  }));
  const covered = queries.map(point => !terrain || Number.isFinite(terrain[point.column]) && point.altitudeFt > terrain[point.column]! / .3048);
  const samples = await sampleRouteWindColumns(manifest, queries, covered, load, signal);
  return locations.map(stencil => blendWind(samples, stencil));
}

/** Compact source columns are shared by stations that use the same grid cell. */
export async function sampleRouteWindColumns(manifest: ForecastManifest, points: readonly ColumnPoint[],
  covered: readonly boolean[], load: (frame: SourceFrame, signal: AbortSignal) => Promise<Float32Array>, signal: AbortSignal): Promise<(WindVector | null)[]> {
  const controller = new AbortController();
  signal = AbortSignal.any([signal, controller.signal]);
  try {
    const hours = new Map<number, SourceFrame[]>();
    const surfaces = new Map(manifest.frames.filter(surfaceWindFrame).map(frame => [frame.validTime, frame]));
    for (const frame of manifest.frames) if (frame.pressureHpa !== undefined) {
      const group = hours.get(frame.validTime) ?? [];
      group.push(frame); hours.set(frame.validTime, group);
    }
    for (const group of hours.values()) group.sort((a, b) => b.pressureHpa! - a.pressureHpa!);
    const times = [...hours.keys()].sort((a, b) => a - b);
    const brackets = points.map((point, i) => {
      const index = times.findIndex(time => time >= point.time), high = times[index];
      const low = high === point.time ? index : index - 1;
      return !covered[i] || low < 0 || high === undefined ? undefined : [low, index] as const;
    });
    // Keep compact columns bounded even when missing records revisit an hour.
    // The provider retains these same arrays across solver iterations.
    const values = new Map<SourceFrame, Float32Array>();
    let bytes = 0;
    const readFrame = async (frame: SourceFrame) => {
      const cached = values.get(frame);
      if (cached) { values.delete(frame); values.set(frame, cached); return cached; }
      const value = await load(frame, signal);
      signal.throwIfAborted();
      while (values.size && bytes + value.byteLength > 4 * 1024 * 1024) {
        const oldest = values.keys().next().value!;
        bytes -= values.get(oldest)!.byteLength; values.delete(oldest);
      }
      values.set(frame, value); bytes += value.byteLength;
      return value;
    };
    // An absent entry is unqueried; undefined is a missing record that may be
    // bridged in time; null is outside usable height/terrain coverage.
    const samples = new Map<number, Map<number, WindVector | null | undefined>>();
    const atTime = async (time: number, requested: number) => {
      const result = samples.get(time) ?? new Map<number, WindVector | null | undefined>();
      if (result.has(requested)) return result;
      samples.set(time, result);
      const levels = hours.get(time)!, surface = surfaces.get(time);
      // Independent searches share each loaded pressure level. Start near ISA,
      // then bracket with valid forecast heights, skipping unavailable records.
      for (let p = 0; p < points.length; p++) {
        const bracket = brackets[p];
        if (!bracket || result.has(p) || p !== requested && (time < times[bracket[0]]! || time > times[bracket[1]]!)) continue;
        let sampled: WindVector | null | undefined = null;
        const point = points[p]!, seed = windSeed(levels, point.altitudeFt);
        let missing = false;
        const read = async (index: number) => {
          signal.throwIfAborted();
          const values = await readFrame(index === levels.length ? surface! : levels[index]!);
          signal.throwIfAborted();
          const offset = point.column * 4;
          const column = values.subarray(offset, offset + 4);
          if (!validWindColumn(column) && !column.some(value => value === GRID_BELOW_GROUND || value === GRID_OUTSIDE)) missing = true;
          return column;
        };
        const nearSurface = async (high?: ArrayLike<number>) => {
          if (!surface) return null;
          const low = await read(levels.length);
          if (!validWindColumn(low)) return null;
          // Use the 10 m wind within its shallow surface layer, above the terrain
          // mask. Above it, require a real pressure-level upper bracket.
          if (point.altitudeFt >= low[0]! - surface.heightAglM / .3048 && point.altitudeFt < low[0]!) return windAtHeight(low[0]!, low);
          return windAtHeight(point.altitudeFt, low, high);
        };
        let index = seed, current = await read(index);
        // A seed may lie below model terrain. Find a valid starting height,
        // without ever using a missing layer as an interpolation endpoint.
        for (let radius = 1; !validWindColumn(current) && radius < levels.length; radius++) {
          for (const candidate of [seed + radius, seed - radius]) {
            if (candidate < 0 || candidate >= levels.length) continue;
            const next = await read(candidate);
            if (validWindColumn(next)) { index = candidate; current = next; break; }
          }
        }
        if (!validWindColumn(current)) sampled = await nearSurface();
        for (let count = 0; count < levels.length && validWindColumn(current); count++) {
          const exact = windAtHeight(point.altitudeFt, current);
          if (exact) { sampled = exact; break; }
          const step = current[0]! < point.altitudeFt ? 1 : -1;
          let nextIndex = index + step;
          if (nextIndex < 0 || nextIndex >= levels.length) {
            if (step < 0) sampled = await nearSurface(current);
            break;
          }
          let next = await read(nextIndex);
          // A level below model terrain ends the downward search. Do not download
          // the remaining underground levels to reach the surface anchor.
          while (!validWindColumn(next) && !(step < 0 && next[0] === GRID_BELOW_GROUND) && nextIndex + step >= 0 && nextIndex + step < levels.length) {
            nextIndex += step; next = await read(nextIndex);
          }
          const low = nextIndex > index ? current : next, high = nextIndex > index ? next : current;
          if (!validWindColumn(next)) {
            if (step < 0) sampled = await nearSurface(current);
            break;
          }
          if (high[0]! <= low[0]!) { missing = false; break; }
          if (point.altitudeFt >= low[0]! && point.altitudeFt <= high[0]!) {
            sampled = windAtHeight(point.altitudeFt, low, high); break;
          }
          index = nextIndex; current = next;
        }
        if (!sampled && missing) sampled = undefined;
        result.set(p, sampled);
      }
      return result;
    };
    const result: (WindVector | null)[] = [];
    for (const [i, point] of points.entries()) {
      signal.throwIfAborted();
      const pair = brackets[i];
      if (!pair) { result.push(null); continue; }
      const seek = async (index: number, step: number) => {
        for (; index >= 0 && index < times.length; index += step) {
          const time = times[index]!, wind = (await atTime(time, i)).get(i);
          if (wind !== undefined) return wind ? { time, wind } : null;
        }
        return null;
      };
      let low: Awaited<ReturnType<typeof seek>>, high: typeof low;
      if (pair[0] === pair[1]) {
        low = await seek(pair[0], -1);
        high = low?.time === point.time ? low : low && await seek(pair[1], 1);
      } else [low, high] = await Promise.all([seek(pair[0], -1), seek(pair[1], 1)]);
      if (!low || !high) { result.push(null); continue; }
      const fraction = low.time === high.time ? 0 : (point.time - low.time) / (high.time - low.time);
      result.push({ eastKt: low.wind.eastKt + fraction * (high.wind.eastKt - low.wind.eastKt),
        northKt: low.wind.northKt + fraction * (high.wind.northKt - low.wind.northKt) });
    }
    return result;
  } finally { controller.abort(); }
}
