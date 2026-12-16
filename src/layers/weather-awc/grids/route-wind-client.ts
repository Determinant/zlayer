import type { FlightWindPoint } from '@zlayer/domain';
import type { RouteWinds } from '../public';
import { GridClient } from './client';
import { shareFileRequest } from '../../../core/storage/shared-file-request';
import { hasWindInput, loadWindPressure, loadWindTerrain } from './prepared-client';
import { readBand } from './packed';
import { gridKey, gridReader } from './format';
import { terrainKey } from './model-terrain';
import { nativeManifest, type ForecastManifest, type NativeFrame, type SourceFrame } from './native-source';
import { sampleRouteWindGrid, windStencil, type WindStencil } from './route-wind-sampling';
import { forecastIsStale } from './presentation';
import { windBlockGroups, windBlockKey, type WindBlockGroup } from './wind-blocks';
import { windBlockCells, loadWindBlockColumns } from './wind-block-client';

type RouteColumns = { key: string; cells: number[]; stencils: WindStencil[]; regions: ReturnType<typeof windBlockCells>;
  values: Map<string, Float32Array>; bytes: number };

/** Reuses AWC acquisition/CPU admission and source caches. Only compact columns
 * are retained here (4 MiB); map grids and derived altitude slices are untouched. */
export function createRouteWindClient(client: GridClient) {
  let retained: RouteColumns | undefined, remembered: ForecastManifest | undefined;
  return async (points: readonly FlightWindPoint[], signal: AbortSignal): Promise<RouteWinds> => {
    signal.throwIfAborted();
    if (points.length > 8192 || points.some(p => ![...p.coordinate, p.altitudeFt, p.time].every(Number.isFinite) ||
      p.altitudeFt < -1500 || p.altitudeFt > 18000)) throw new Error('Invalid route wind sample request');
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    const record = await client.catalog('winds', signal, online);
    signal.throwIfAborted();
    const manifest = record.manifest;
    if (!manifest) throw new Error(record.error ?? 'Wind forecast unavailable');
    const result = (samples: RouteWinds['samples']): RouteWinds => ({ samples, runTime: manifest.runTime,
      ...(record.checkedAt === undefined ? {} : { checkedAt: record.checkedAt }),
      stale: forecastIsStale(record, manifest, Date.now(), !online) });
    const key = JSON.stringify([manifest.grid, points.map(p => p.coordinate)]);
    if (retained?.key !== key) {
      retained?.values.clear();
      const indices = new Map<number, number>();
      const stencils = points.map(p => windStencil(manifest.grid, p.coordinate).map(({ cell, weight }) => {
        if (!indices.has(cell)) indices.set(cell, indices.size);
        return { cell: indices.get(cell)!, weight };
      }));
      const cells = [...indices.keys()];
      retained = { key, cells, stencils, regions: windBlockCells(manifest.grid, cells), values: new Map(), bytes: 0 };
    }
    const columns = retained, { stencils, cells } = columns;
    if (!stencils.some(stencil => stencil.length)) return result(points.map(() => null));
    const cached = (key: string) => {
      const value = columns.values.get(key);
      if (value) { columns.values.delete(key); columns.values.set(key, value); }
      return value;
    };
    const keep = (key: string, value: Float32Array) => {
      if (columns !== retained || columns.values.has(key)) return;
      while (columns.values.size && (columns.bytes + value.byteLength > 4 * 1024 * 1024 || columns.values.size >= 128)) {
        const oldest = columns.values.keys().next().value!;
        columns.bytes -= columns.values.get(oldest)!.byteLength; columns.values.delete(oldest);
      }
      columns.values.set(key, value); columns.bytes += value.byteLength;
    };
    const loadColumn = (key: string, load: (signal: AbortSignal) => Promise<Float32Array>, requestSignal = signal): Promise<Float32Array> => {
      const value = cached(key);
      if (value) return Promise.resolve(value);
      // Share compact extraction only for identical geometry; source decoding
      // is independently shared with map consumers by the prepared-file cache.
      return shareFileRequest(JSON.stringify(['route-wind-columns', client.baseUrl, columns.key, key, online]), requestSignal, undefined,
        async signal => ({ value: await load(signal), saved: false })).then(({ value }) => {
        requestSignal.throwIfAborted();
        keep(key, value);
        return value;
      });
    };
    const groups = nativeManifest(manifest) && manifest.windBlocks ? windBlockGroups(manifest) : [];
    const byFrame = new Map(groups.filter(group => !group.terrain).flatMap(group => group.frames.map(frame => [frame, group] as const)));
    const loadGroup = async (group: WindBlockGroup, requestSignal: AbortSignal) => {
      if (!nativeManifest(manifest)) throw new Error('Regional winds require a native catalog');
      const key = JSON.stringify(['route-wind-blocks', client.baseUrl, columns.key, windBlockKey(manifest, group), online]);
      const { value } = await shareFileRequest(key, requestSignal, undefined, async signal => ({ saved: false,
        value: await loadWindBlockColumns(client.baseUrl, manifest, group, columns.regions, cells.length, signal, online) }));
      requestSignal.throwIfAborted();
      group.frames.forEach((frame, i) => keep(group.terrain ? terrainKey(manifest, frame) : gridKey(manifest, frame), value[i]!));
      return value;
    };
    let terrain: Float32Array | undefined;
    if (nativeManifest(manifest)) {
      const frame = manifest.frames[0]!, key = terrainKey(manifest, frame);
      terrain = await loadColumn(key, async signal => {
        if (groups.length && !await hasWindInput(client.baseUrl, manifest, frame, true, signal)) return (await loadGroup(groups[0]!, signal))[0]!;
        const heights = await loadWindTerrain(client.baseUrl, manifest, frame, signal, online);
        return Float32Array.from(cells, cell => heights[cell]!);
      });
    }
    const load = (frame: SourceFrame, signal: AbortSignal): Promise<Float32Array> => loadColumn(gridKey(manifest, frame), async signal => {
      const group = byFrame.get(frame as NativeFrame);
      if (group && nativeManifest(manifest) && !await hasWindInput(client.baseUrl, manifest, frame as NativeFrame, false, signal)) {
        return (await loadGroup(group, signal))[group.frames.indexOf(frame as NativeFrame)]!;
      }
      const grid = nativeManifest(manifest)
        ? await loadWindPressure(client.baseUrl, manifest, frame as NativeFrame, signal, online)
        : await client.load(manifest, frame, signal, online);
      const result = new Float32Array(cells.length * 4);
      manifest.fields.forEach((field, band) => {
        const read = 'bands' in grid ? readBand(grid.bands[band]!) : gridReader(grid, field);
        cells.forEach((cell, i) => { result[i * 4 + band] = read(cell); });
      });
      return result;
    }, signal);
    const samples = await sampleRouteWindGrid(manifest, points, stencils, terrain, load, signal);
    signal.throwIfAborted();
    if (samples.some(Boolean) && remembered !== manifest) {
      const saved = await client.remember(manifest, signal);
      signal.throwIfAborted();
      if (saved) remembered = manifest;
    }
    return result(samples);
  };
}
