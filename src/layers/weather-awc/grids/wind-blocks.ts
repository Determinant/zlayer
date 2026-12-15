import { gridKey } from './identity';
import { terrainKey } from './model-terrain';
import { surfaceWindFrame, type NativeFrame, type NativeManifest } from './native-source';
import { inflateGridBytes, unpackGrid, type GridBand } from './packed';

/** Delivery layout only: no resampling or change to the native field values. */
export const WIND_BLOCK_SIZE = 128;
const WIND_BLOCK_LEVELS = 4;
export const WIND_BLOCK_MAX_BYTES = 2 * 1024 * 1024;
export const WIND_BLOCK_ARCHIVE_MAX_BYTES = 128 * 1024 * 1024;
export type WindBlockGroup = { terrain: boolean; frames: NativeFrame[] };
export type WindBlock = { levels: GridBand[][]; terrain?: Float32Array<ArrayBuffer> };

export function windBlockGroups(manifest: NativeManifest): WindBlockGroup[] {
  const groups: WindBlockGroup[] = [{ terrain: true, frames: [manifest.frames[0]!] }];
  const hours = [...new Set(manifest.frames.map(frame => frame.validTime))].sort((a, b) => a - b);
  for (const hour of hours) {
    const frames = manifest.frames.filter(frame => frame.validTime === hour);
    const surface = frames.find(surfaceWindFrame);
    if (surface) groups.push({ terrain: false, frames: [surface] });
    const levels = frames.filter(frame => frame.pressureHpa !== undefined).sort((a, b) => b.pressureHpa! - a.pressureHpa!);
    for (let i = 0; i < levels.length; i += WIND_BLOCK_LEVELS) groups.push({ terrain: false, frames: levels.slice(i, i + WIND_BLOCK_LEVELS) });
  }
  return groups;
}

export const windBlockKey = (manifest: NativeManifest, group: WindBlockGroup) => JSON.stringify(['wind-blocks-v1', WIND_BLOCK_SIZE,
  group.terrain ? [terrainKey(manifest, group.frames[0]!)] : group.frames.map(frame => gridKey(manifest, frame))]);
export function windBlockPath(manifest: NativeManifest, group: WindBlockGroup, identity: string): string {
  const frame = group.frames[0]!, lead = group.terrain ? 0 : (frame.validTime - manifest.runTime) / 3600000;
  const level = group.terrain ? 'terrain' : frame.heightAglM ? 'agl10' : `p${frame.pressureHpa}`;
  return `winds/${manifest.runTime}-${lead}-${level}-${identity}.zwb`;
}

export function windBlockGeometry(grid: Pick<NativeManifest['grid'], 'width' | 'height'>, tile: number) {
  const columns = Math.ceil(grid.width / WIND_BLOCK_SIZE), rows = Math.ceil(grid.height / WIND_BLOCK_SIZE);
  if (!Number.isInteger(tile) || tile < 0 || tile >= columns * rows) throw new Error('Invalid wind block index');
  const x = tile % columns * WIND_BLOCK_SIZE, y = Math.floor(tile / columns) * WIND_BLOCK_SIZE;
  return { x, y, width: Math.min(WIND_BLOCK_SIZE, grid.width - x), height: Math.min(WIND_BLOCK_SIZE, grid.height - y) };
}

/** One compressed regional file contains either terrain or up to four packed levels. */
export async function decodeWindBlock(compressed: ArrayBuffer, geometry: { width: number; height: number },
  fields: NativeManifest['fields'], count: number, terrain: boolean): Promise<WindBlock> {
  const buffer = await inflateGridBytes(compressed, WIND_BLOCK_MAX_BYTES);
  const view = new DataView(buffer), header = 16 + count * 4;
  if (buffer.byteLength < header || new TextDecoder().decode(new Uint8Array(buffer, 0, 8)) !== 'ZAWCCOL1' ||
    view.getUint16(8, true) !== geometry.width || view.getUint16(10, true) !== geometry.height ||
    view.getUint16(12, true) !== count || view.getUint16(14, true) !== Number(terrain) || count < 1 || count > WIND_BLOCK_LEVELS) {
    throw new Error('Invalid wind block header');
  }
  let offset = header;
  const levels: GridBand[][] = [];
  let heights: Float32Array<ArrayBuffer> | undefined;
  for (let i = 0; i < count; i++) {
    const length = view.getUint32(16 + i * 4, true);
    if (length % 4 || offset + length > buffer.byteLength) throw new Error('Invalid wind block length');
    if (terrain) {
      if (count !== 1 || length !== geometry.width * geometry.height * 4) throw new Error('Invalid wind block terrain');
      heights = new Float32Array(length / 4);
      for (let cell = 0; cell < heights.length; cell++) {
        const value = view.getFloat32(offset + cell * 4, true);
        if (!Number.isNaN(value) && (!Number.isFinite(value) || value < -500 || value > 10000)) throw new Error('Invalid wind block terrain height');
        heights[cell] = value;
      }
    } else levels.push(unpackGrid(buffer.slice(offset, offset + length), { grid: geometry, fields }));
    offset += length;
  }
  if (offset !== buffer.byteLength) throw new Error('Invalid wind block trailing bytes');
  return { levels, ...(heights ? { terrain: heights } : {}) };
}
