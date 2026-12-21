import type { FlightWindPoint } from '@zlayer/domain';
import type { RouteWinds } from '../public';
import { GridClient } from './client';
import { shareFileRequest, type PluginFileResult } from '../../../core/storage/shared-file-request';
import { hasWindInput, loadWindPressure, loadWindTerrain, type WindFile } from './prepared-client';
import { readBand } from './packed';
import { gridKey, gridReader } from './format';
import { terrainKey } from './model-terrain';
import { nativeManifest, type ForecastManifest, type SourceFrame } from './native-source';
import { sampleRouteWindGrid, windStencil, type WindStencil } from './route-wind-sampling';
import { forecastFreshUntil, forecastIsStale } from './presentation';
import { windHours } from './wind-levels';
import { windBlockGroups, windBlockKey, type WindBlockGroup } from './wind-blocks';
import { windBlockCells, loadWindBlockColumns } from './wind-block-client';

type Input = WindFile | SourceFrame;
type Receipt = { file: Input; saved: boolean };
type Columns = { levels: Float32Array[]; receipt: Receipt };
type Load = (signal: AbortSignal) => Promise<PluginFileResult<{ levels: Float32Array[]; file: Input }>>;

// Check once per namespace just before replacing the pointer. A receipt may
// outlive its file, including between a failed catalog save and a warm retry.
async function stillSaved(client: GridClient, manifest: ForecastManifest, used: Set<Receipt>, signal: AbortSignal) {
  const batches = new Map<WindFile['retained'], Receipt[]>(), archive: Receipt[] = [];
  for (const receipt of used) {
    const file = receipt.file;
    if (!('retained' in file)) { archive.push(receipt); continue; }
    const batch = batches.get(file.retained) ?? [];
    batch.push(receipt); batches.set(file.retained, batch);
  }
  const reconcile = (batch: Receipt[], found: boolean[]) => {
    batch.forEach((receipt, i) => { if (!found[i]) receipt.saved = false; });
  };
  if (archive.length) reconcile(archive, await client.checkSaved(manifest, archive.map(r => r.file as SourceFrame), signal));
  for (const [retained, batch] of batches)
    reconcile(batch, await retained(batch.map(r => (r.file as WindFile).source), signal));
  return [...used].every(r => r.saved);
}

function routeColumns(grid: string, manifest: ForecastManifest, points: readonly FlightWindPoint[], checkedAt?: number) {
  const coordinates = points.map(p => [...p.coordinate]);
  const key = JSON.stringify([grid, coordinates]);
  const weights = coordinates.map(point => windStencil(manifest.grid, point));
  const cells = [...new Set(weights.flatMap(stencil => stencil.map(s => s.cell)))];
  const regions = nativeManifest(manifest) && manifest.windBlocks ? windBlockCells(manifest.grid, cells) : undefined;
  // All bands, including terrain, use the same compact index inside a tile.
  const locations = new Map<number, { tile: number; cell: number }>();
  if (regions) regions.forEach((samples, tile) => samples.forEach(({ index }, cell) => locations.set(cells[index]!, { tile, cell })));
  else cells.forEach((source, cell) => locations.set(source, { tile: 0, cell }));
  const stencils: WindStencil[] = weights.map(stencil => stencil.map(({ cell, weight }) => ({ ...locations.get(cell)!, weight })));

  const values = new Map<string, Columns>();
  let count = 0, bytes = 0;
  const remove = (id: string) => {
    const { levels } = values.get(id)!;
    count -= levels.length; bytes -= levels.length * levels[0]!.byteLength;
    values.delete(id);
  };
  return { key, cells, regions, stencils, values,
    matches(next: string, stations: readonly FlightWindPoint[]) {
      return grid === next && coordinates.length === stations.length && coordinates.every((point, i) =>
        point[0] === stations[i]!.coordinate[0] && point[1] === stations[i]!.coordinate[1]);
    },
    refresh(time?: number) {
      if (checkedAt === time) return;
      checkedAt = time;
      for (const [id, column] of values) if (!column.receipt.saved) remove(id);
    },
    keep(id: string, column: Columns) {
      if (values.has(id)) values.delete(id);
      else { count += column.levels.length; bytes += column.levels.length * column.levels[0]!.byteLength; }
      values.set(id, column);
      while (count > 128 || bytes > 4 * 1024 * 1024) remove(values.keys().next().value!);
    },
  };
}

function delivery(manifest: ForecastManifest) {
  const groups = nativeManifest(manifest) && manifest.windBlocks ? windBlockGroups(manifest) : [];
  const byFrame = new Map<SourceFrame, WindBlockGroup>();
  for (const group of groups) if (!group.terrain) for (const frame of group.frames) byFrame.set(frame, group);
  return { manifest, terrain: groups[0], byFrame, hours: windHours(manifest), grid: JSON.stringify([manifest.grid, !!groups[0]]) };
}

export function createRouteWindClient(client: GridClient) {
  let retained: ReturnType<typeof routeColumns> | undefined, remembered: ForecastManifest | undefined;
  let catalog: ReturnType<typeof delivery> | undefined;
  return async (points: readonly FlightWindPoint[], signal: AbortSignal): Promise<RouteWinds> => {
    signal.throwIfAborted();
    if (points.length > 8192 || points.some(p => !Number.isFinite(p.coordinate[0]) || !Number.isFinite(p.coordinate[1]) ||
      !Number.isFinite(p.altitudeFt) || !Number.isFinite(p.time) ||
      p.altitudeFt < -1500 || p.altitudeFt > 18000)) throw new Error('Invalid route wind sample request');
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    const record = await client.catalog('winds', signal, online);
    signal.throwIfAborted();
    const manifest = record.manifest;
    if (!manifest) throw new Error(record.error ?? 'Wind forecast unavailable');
    if (catalog?.manifest !== manifest) catalog = delivery(manifest);
    const { hours, terrain, byFrame, grid } = catalog;
    const result = (samples: RouteWinds['samples']): RouteWinds => ({ samples, runTime: manifest.runTime,
      ...(hours.length ? { validTime: { from: hours[0]!.validTime, until: hours.at(-1)!.validTime } } : {}),
      ...(record.checkedAt === undefined ? {} : { checkedAt: record.checkedAt, freshUntil: forecastFreshUntil(record.checkedAt, manifest) }),
      stale: forecastIsStale(record, manifest, Date.now(), !online) });
    if (!retained?.matches(grid, points)) {
      retained?.values.clear();
      retained = routeColumns(grid, manifest, points, record.checkedAt);
    }
    const columns = retained, { key, cells, regions, values } = columns;
    const stencils = points.map(({ time }, i) => hours.length && time >= hours[0]!.validTime && time <= hours.at(-1)!.validTime
      ? columns.stencils[i]! : []);
    if (!stencils.some(stencil => stencil.length)) return result(points.map(() => null));
    if (online) columns.refresh(record.checkedAt);
    const used = new Set<Receipt>();
    const read = async (id: string, signal: AbortSignal, load: Load) => {
      let column = values.get(id);
      if (!column) {
        const { value, saved } = await shareFileRequest(JSON.stringify(['route-wind', client.baseUrl, key, id, online]), signal, undefined, load);
        signal.throwIfAborted();
        column = { levels: value.levels, receipt: { file: value.file, saved } };
      }
      if (columns === retained) columns.keep(id, column);
      used.add(column.receipt);
      return column.levels;
    };

    const planeColumns = async (frame: SourceFrame, ground: boolean, signal: AbortSignal) => {
      if (ground && nativeManifest(manifest) && 'records' in frame) {
        const { value, saved, file } = await loadWindTerrain(client.baseUrl, manifest, frame, signal, online);
        return { value: { levels: [Float32Array.from(cells, cell => value[cell]!)], file }, saved };
      }
      const { value: grid, saved, file } = nativeManifest(manifest) && 'records' in frame
        ? await loadWindPressure(client.baseUrl, manifest, frame, signal, online)
        : await client.load(manifest, frame, signal, online).then(value => ({ value, saved: client.saved(value), file: frame }));
      const level = new Float32Array(cells.length * 4);
      manifest.fields.forEach((field, band) => {
        const read = 'bands' in grid ? readBand(grid.bands[band]!) : gridReader(grid, field);
        cells.forEach((cell, i) => { level[i * 4 + band] = read(cell); });
      });
      return { value: { levels: [level], file }, saved };
    };

    // A saved map plane supplies all regions. Otherwise a single regional
    // file supplies only this tile, including its adjacent pressure levels.
    const load = async (frame: SourceFrame, signal: AbortSignal, tile: number, ground = false) => {
      const group = ground ? terrain : byFrame.get(frame);
      const plane = ground && nativeManifest(manifest) && 'records' in frame ? terrainKey(manifest, frame) : gridKey(manifest, frame);
      const region = regions?.get(tile);
      if (group && region && nativeManifest(manifest) && 'records' in frame && !values.has(plane)) {
        const id = `${windBlockKey(manifest, group)}/${tile}`;
        if (values.has(id) || !await hasWindInput(client.baseUrl, manifest, frame, ground, signal)) {
          const levels = await read(id, signal, signal => loadWindBlockColumns(client.baseUrl, manifest, group, tile, region, signal, online));
          return levels[group.frames.indexOf(frame)]!;
        }
      }
      const [full] = await read(plane, signal, signal => planeColumns(frame, ground, signal));
      if (!region) return full!;
      const stride = ground ? 1 : 4;
      const local = new Float32Array(region.length * stride);
      region.forEach(({ index }, i) => {
        for (let b = 0; b < stride; b++) local[i * stride + b] = full![index * stride + b]!;
      });
      return local;
    };

    const heights: Float32Array[] = [];
    if (nativeManifest(manifest)) {
      const tiles = new Set(stencils.flatMap(stencil => stencil.map(s => s.tile!)));
      const controller = new AbortController(), work = AbortSignal.any([signal, controller.signal]);
      try {
        await Promise.all([...tiles].map(async tile => { heights[tile] = await load(manifest.frames[0]!, work, tile, true); }));
      } finally { controller.abort(); }
    }
    const samples = await sampleRouteWindGrid(manifest, points, stencils, heights.length ? heights : undefined, load, signal);
    signal.throwIfAborted();
    if (remembered !== manifest && samples.some(Boolean) && [...used].every(r => r.saved)) {
      const saved = await client.remember(manifest, signal, signal => stillSaved(client, manifest, used, signal));
      signal.throwIfAborted();
      if (saved) remembered = manifest;
    }
    return result(samples);
  };
}
