import type { FlightWindPoint, WindVector } from '@zlayer/domain';
import { GRID_BELOW_GROUND, GRID_OUTSIDE, type AwcGridManifest } from '@zlayer/contracts';
import type { ForecastManifest, SourceFrame } from './native-source';
import { isGridSentinel } from './values';
import { windHours, windSeed } from './wind-levels';

export type WindStencil = readonly { cell: number; weight: number; tile?: number }[];
type LoadColumns = (frame: SourceFrame, signal: AbortSignal, tile: number) => Promise<Float32Array>;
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

function validWindColumn(values: ArrayLike<number>, offset = 0): boolean {
  for (let i = offset; i < offset + 3; i++) if (!Number.isFinite(values[i]) || isGridSentinel(values[i]!)) return false;
  return true;
}

function interpolate(low: WindVector, high: WindVector, fraction: number): WindVector {
  return { eastKt: low.eastKt + fraction * (high.eastKt - low.eastKt),
    northKt: low.northKt + fraction * (high.northKt - low.northKt) };
}

/** Heights, not ISA pressure altitudes, determine the MSL bracket. */
export function windAtHeight(altitude: number, first: ArrayLike<number>, second?: ArrayLike<number>, offset = 0): WindVector | null {
  if (!validWindColumn(first, offset)) return null;
  const low = first[offset]!, eastKt = first[offset + 1]!, northKt = first[offset + 2]!;
  if (Math.abs(altitude - low) < 1e-5) return { eastKt, northKt };
  if (!second || !validWindColumn(second, offset) || second[offset]! <= low || altitude < low || altitude > second[offset]!) return null;
  const fraction = (altitude - low) / (second[offset]! - low);
  return { eastKt: eastKt + fraction * (second[offset + 1]! - eastKt),
    northKt: northKt + fraction * (second[offset + 2]! - northKt) };
}

type ColumnPoint = Pick<FlightWindPoint, 'altitudeFt' | 'time'> & { column: number; tile?: number };
type Hour = ReturnType<typeof windHours>[number];
type Columns = (Float32Array | undefined)[];
const COLUMN_BYTES = 4 * 1024 * 1024;
const masked = (n: number) => n === GRID_BELOW_GROUND || n === GRID_OUTSIDE;
// Only missing records may be bridged in time. A boundary ends the search.
type ColumnWind = WindVector | 'missing' | 'boundary';

/** A hit is entirely synchronous. Suspend only for an unloaded pressure level
 * or surface anchor, keeping the current bracket even if an old frame is evicted. */
function* sampleHeight({ column, altitudeFt }: ColumnPoint, { levels, surface }: Hour, columns: Columns):
  Generator<number, ColumnWind, Float32Array> {
  const offset = column * 4, seed = windSeed(levels, altitudeFt);
  let missing = false;
  const valid = (values: Float32Array) => {
    if (validWindColumn(values, offset)) return true;
    for (let i = offset; i < offset + 4; i++) if (masked(values[i]!)) return false;
    missing = true;
    return false;
  };
  // Search above and below the seed for a usable starting height.
  let index = seed, current = columns[index] ?? (yield index);
  let found = valid(current);
  for (let radius = 1; !found && radius < levels.length; radius++) {
    for (const candidate of [seed + radius, seed - radius]) {
      if (candidate < 0 || candidate >= levels.length) continue;
      const next = columns[candidate] ?? (yield candidate);
      if (valid(next)) { index = candidate; current = next; found = true; break; }
    }
  }
  if (found) {
    const step = current[offset]! < altitudeFt ? 1 : -1;
    if (Math.abs(current[offset]! - altitudeFt) < 1e-5) return windAtHeight(altitudeFt, current, undefined, offset)!;
    for (index += step; index >= 0 && index < levels.length; index += step) {
      const next = columns[index] ?? (yield index);
      if (!valid(next)) {
        if (step < 0 && next[offset] === GRID_BELOW_GROUND) break;
        continue;
      }
      const low = step > 0 ? current : next, high = step > 0 ? next : current;
      if (high[offset]! <= low[offset]!) return 'boundary';
      if (altitudeFt >= low[offset]! && altitudeFt <= high[offset]!) return windAtHeight(altitudeFt, low, high, offset)!;
      if (Math.abs(next[offset]! - altitudeFt) < 1e-5) return windAtHeight(altitudeFt, next, undefined, offset)!;
      current = next;
    }
    if (step > 0) return missing ? 'missing' : 'boundary';
  }
  // Terrain already excludes ground. The rounded 10 m anchor is not a second floor.
  if (surface) {
    const low = columns[levels.length] ?? (yield levels.length);
    if (valid(low)) {
      const wind = windAtHeight(Math.max(altitudeFt, low[offset]!), low, found ? current : undefined, offset);
      if (wind) return wind;
    }
  }
  return missing ? 'missing' : 'boundary';
}

/** Resolve altitude/time at each surrounding cell before interpolating position.
 * Stencils index compact, deduplicated source columns rather than full grids. */
export async function sampleRouteWindGrid(manifest: ForecastManifest, points: readonly FlightWindPoint[], stencils: readonly WindStencil[],
  terrain: readonly Float32Array[] | undefined, load: LoadColumns, signal: AbortSignal): Promise<(WindVector | null)[]> {
  const queries: ColumnPoint[] = [];
  signal.throwIfAborted();
  if (!terrain && windHours(manifest).some(hour => hour.surface)) return points.map(() => null);
  const locations = points.map(({ altitudeFt, time }, i) => {
    const weights = [];
    for (const { cell, weight, tile = 0 } of stencils[i]!) {
      if (terrain) {
        const ground = terrain[tile]?.[cell];
        if (ground === undefined || !Number.isFinite(ground) || altitudeFt <= ground / .3048) continue;
      }
      weights.push({ cell: queries.length, weight });
      queries.push({ altitudeFt, time, column: cell, tile });
    }
    return weights;
  });
  const samples = await sampleRouteWindColumns(manifest, queries, load, signal);
  return locations.map(stencil => blendWind(samples, stencil));
}

// The provider owns the cross-request cache. These references only keep the
// current search fast when a missing record sends it back to an earlier hour.
function columnLoader(load: LoadColumns, signal: AbortSignal) {
  const retained = new Set<{ frames: Columns; level: number }>();
  let bytes = 0;
  return async (frames: Columns, hour: Hour, tile: number, level: number) => {
    const values = await load(hour.levels[level] ?? hour.surface!, signal, tile);
    signal.throwIfAborted();
    if (values.byteLength > COLUMN_BYTES) return values;
    while (bytes + values.byteLength > COLUMN_BYTES) {
      const oldest = retained.values().next().value!;
      bytes -= oldest.frames[oldest.level]!.byteLength;
      oldest.frames[oldest.level] = undefined;
      retained.delete(oldest);
    }
    frames[level] = values;
    bytes += values.byteLength;
    retained.add({ frames, level });
    return values;
  };
}

type Bracket = { point: ColumnPoint; start: number; end: number; low?: ColumnWind; high?: ColumnWind };

/** Compact source columns are shared by stations that use the same grid cell. */
export async function sampleRouteWindColumns(manifest: ForecastManifest, points: readonly ColumnPoint[],
  load: LoadColumns, signal: AbortSignal): Promise<(WindVector | null)[]> {
  const controller = new AbortController();
  signal = AbortSignal.any([signal, controller.signal]);
  signal.throwIfAborted();
  const hours = windHours(manifest), read = columnLoader(load, signal);
  const pending = hours.map(() => [] as Bracket[]);
  const brackets = points.map((point): Bracket | undefined => {
    const end = hours.findIndex(hour => hour.validTime >= point.time);
    const start = hours[end]?.validTime === point.time ? end : end - 1;
    if (start < 0) return;
    const bracket = { point, start, end };
    pending[start]!.push(bracket);
    if (start !== end) pending[end]!.push(bracket);
    return bracket;
  });

  const columns = hours.map(() => new Map<number, Columns>());
  let hasMissing = false;
  async function sampleBatch(index: number, batch: Bracket[]) {
    const hour = hours[index]!, tiles = columns[index]!;
    // Only one result per cell is needed. Reuse requires exactly the same
    // height, hour and tile. The station's own ETA is applied afterwards.
    const previous = new Map<number, Map<number, { altitude: number; wind: ColumnWind }>>();
    for (const bracket of batch) {
      const { point } = bracket, tile = point.tile ?? 0;
      let cells = previous.get(tile);
      if (!cells) { cells = new Map(); previous.set(tile, cells); }
      let cached = cells.get(point.column);
      if (cached?.altitude !== point.altitudeFt) {
        let frames = tiles.get(tile);
        if (!frames) { frames = []; tiles.set(tile, frames); }
        const search = sampleHeight(point, hour, frames);
        let step = search.next();
        while (!step.done) step = search.next(await read(frames, hour, tile, step.value));
        cached = { altitude: point.altitudeFt, wind: step.value };
        cells.set(point.column, cached);
        if (step.value === 'missing') hasMissing = true;
      }
      if (index <= bracket.start) bracket.low = cached.wind;
      if (index >= bracket.end) bracket.high = cached.wind;
    }
  }

  try {
    // Each original hour runs once. The two enclosing hours can load in parallel.
    for (let i = 0; i < hours.length; i++) {
      signal.throwIfAborted();
      const batch = pending[i]!;
      if (!batch.length) continue;
      if (batch.some(b => b.end === i + 1)) {
        await Promise.all([sampleBatch(i, batch), sampleBatch(i + 1, pending[i + 1]!)]);
        i++;
      } else await sampleBatch(i, batch);
    }
    // Expand missing brackets by hour, so repeated cells still share one
    // height search. A mask or exhausted endpoint cannot be interpolated.
    if (hasMissing) for (const side of ['low', 'high'] as const) {
      const earlier = side === 'low', edge = earlier ? 'start' : 'end', step = earlier ? -1 : 1;
      const queue = hours.map(() => [] as Bracket[]);
      const enqueue = (bracket: Bracket) => {
        if (bracket[side] === 'missing') queue[bracket[edge] + step]?.push(bracket);
      };
      for (const bracket of brackets) {
        if (!bracket || bracket.high === 'boundary' || bracket.low === 'boundary') continue;
        if (earlier ? bracket.high === 'missing' && bracket.end === hours.length - 1 : bracket.low === 'missing') continue;
        enqueue(bracket);
      }
      for (let i = earlier ? hours.length - 1 : 0; i >= 0 && i < hours.length; i += step) {
        const batch = queue[i]!;
        if (!batch.length) continue;
        signal.throwIfAborted();
        await sampleBatch(i, batch);
        for (const bracket of batch) {
          bracket[edge] = i;
          enqueue(bracket);
        }
        batch.length = 0;
      }
    }
    signal.throwIfAborted();
    return brackets.map(bracket => {
      if (!bracket || typeof bracket.low !== 'object' || typeof bracket.high !== 'object') return null;
      const { start, end } = bracket, time = hours[start]!.validTime;
      return start === end ? bracket.low : interpolate(bracket.low, bracket.high,
        (bracket.point.time - time) / (hours[end]!.validTime - time));
    });
  } finally { controller.abort(); }
}
