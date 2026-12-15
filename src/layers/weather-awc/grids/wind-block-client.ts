import { pluginStorage } from '../storage';
import { acquireForecast } from './loading';
import { digest, downloadPrepared } from './prepared-client';
import { inWorker } from './worker-client';
import { readBand } from './packed';
import type { NativeManifest } from './native-source';
import { WIND_BLOCK_MAX_BYTES, WIND_BLOCK_SIZE, windBlockKey, windBlockPath, windBlockGeometry, type WindBlock, type WindBlockGroup } from './wind-blocks';

const files = pluginStorage.files('wind-blocks', {
  maxEntries: 128, maxBytes: 32 * 1024 * 1024, maxFileBytes: WIND_BLOCK_MAX_BYTES, maxUnusedMs: 48 * 3600000,
});

export function windBlockCells(grid: NativeManifest['grid'], cells: readonly number[]) {
  const tiles = new Map<number, { index: number; cell: number }[]>(), columns = Math.ceil(grid.width / WIND_BLOCK_SIZE);
  cells.forEach((cell, index) => {
    const x = cell % grid.width, y = Math.floor(cell / grid.width);
    const tile = Math.floor(y / WIND_BLOCK_SIZE) * columns + Math.floor(x / WIND_BLOCK_SIZE), geometry = windBlockGeometry(grid, tile);
    const samples = tiles.get(tile) ?? [];
    samples.push({ index, cell: (y - geometry.y) * geometry.width + x - geometry.x }); tiles.set(tile, samples);
  });
  return tiles;
}

/** AWC owns both delivery views. Core coalesces/authenticates each immutable block;
 * only the compact requested columns survive extraction. */
export async function loadWindBlockColumns(baseUrl: string, manifest: NativeManifest, group: WindBlockGroup,
  cells: ReturnType<typeof windBlockCells>, count: number, signal: AbortSignal, online: boolean): Promise<Float32Array[]> {
  const identity = await digest(new TextEncoder().encode(windBlockKey(manifest, group)).buffer);
  const path = windBlockPath(manifest, group, identity);
  const values = group.frames.map(() => new Float32Array(count * (group.terrain ? 1 : 4)));
  const controller = new AbortController(), work = AbortSignal.any([signal, controller.signal]);
  try {
    await Promise.all([...cells].map(async ([tile, samples]) => {
      const source = { url: new URL(`${path}/${tile}.gz`, baseUrl).href, identity: `${identity}/${tile}` };
      const geometry = windBlockGeometry(manifest.grid, tile);
      const block = await files.derive({ ...source, label: 'Regional wind input', signal: work, cacheOnly: !online, run: acquireForecast,
        create: signal => downloadPrepared(source, signal, WIND_BLOCK_MAX_BYTES),
        validate: (bytes, signal) => inWorker(signal, worker => worker.call<WindBlock>(remote =>
          remote.decodeWindBlock(bytes, geometry, manifest.fields, group.frames.length, group.terrain))) });
      work.throwIfAborted();
      if (group.terrain) samples.forEach(({ index, cell }) => { values[0]![index] = block.terrain![cell]!; });
      else block.levels.forEach((level, i) => level.forEach((band, b) => {
        const read = readBand(band);
        samples.forEach(({ index, cell }) => { values[i]![index * 4 + b] = read(cell); });
      }));
    }));
    return values;
  } finally { controller.abort(); }
}
