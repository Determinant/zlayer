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
  tile: number, cells: readonly { cell: number }[], signal: AbortSignal, online: boolean) {
  const identity = await digest(new TextEncoder().encode(windBlockKey(manifest, group)).buffer);
  const path = windBlockPath(manifest, group, identity);
  const source = { url: new URL(`${path}/${tile}.gz`, baseUrl).href, identity: `${identity}/${tile}` };
  const geometry = windBlockGeometry(manifest.grid, tile);
  const { value: block, saved } = await files.deriveResult({ ...source, label: 'Regional wind input', signal, cacheOnly: !online, run: acquireForecast,
    create: signal => downloadPrepared(source, signal, WIND_BLOCK_MAX_BYTES),
    validate: (bytes, signal) => inWorker(signal, worker => worker.call<WindBlock>(remote =>
      remote.decodeWindBlock(bytes, geometry, manifest.fields, group.frames.length, group.terrain))) });
  signal.throwIfAborted();
  const levels = group.terrain ? [Float32Array.from(cells, ({ cell }) => block.terrain![cell]!)] : block.levels.map(level => {
    const values = new Float32Array(cells.length * 4);
    level.forEach((band, b) => {
      const read = readBand(band);
      cells.forEach(({ cell }, index) => { values[index * 4 + b] = read(cell); });
    });
    return values;
  });
  return { value: { levels, file: { source, retained: files.retained } }, saved };
}
