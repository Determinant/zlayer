import { gzipSync } from 'node:zlib';
import type { FileHandle } from 'node:fs/promises';
import { digest } from './upstream';
import { HttpError } from './weather-resources';
import type { NativeManifest } from '../../src/layers/weather-awc/grids/native-source';
import { readModelTerrain } from '../../src/layers/weather-awc/grids/model-terrain';
import { inflatePacked, inflateGridBytes, unpackGrid, readBand, packGrid } from '../../src/layers/weather-awc/grids/packed';
import { WIND_BLOCK_SIZE, WIND_BLOCK_MAX_BYTES, WIND_BLOCK_ARCHIVE_MAX_BYTES, windBlockGeometry, type WindBlockGroup } from '../../src/layers/weather-awc/grids/wind-blocks';

const HEADER_BYTES = 16, ENTRY_BYTES = 40;

/** A bounded materialized view of already prepared files, using the existing CPU pool.
 * One indexed archive avoids a disk/cache entry for every regional block. */
export async function prepareWindBlocks(manifest: Pick<NativeManifest, 'grid' | 'fields'>, group: WindBlockGroup, read: (index: number) => Promise<ArrayBuffer>): Promise<ArrayBuffer> {
  const columns = Math.ceil(manifest.grid.width / WIND_BLOCK_SIZE), rows = Math.ceil(manifest.grid.height / WIND_BLOCK_SIZE);
  const sources = [];
  for (let i = 0; i < group.frames.length; i++) {
    const compressed = await read(i);
    sources.push(group.terrain
      ? [readModelTerrain(await inflateGridBytes(compressed, 168 + manifest.grid.width * manifest.grid.height * 4), manifest.grid).values]
      : unpackGrid(await inflatePacked(compressed, manifest), manifest));
  }
  const blocks: Buffer[] = [], index = Buffer.alloc(HEADER_BYTES + columns * rows * ENTRY_BYTES);
  index.write('ZAWCBLK1'); index.writeUInt16LE(columns, 8); index.writeUInt16LE(rows, 10); index.writeUInt32LE(columns * rows, 12);
  let offset = index.length;
  for (let tile = 0; tile < columns * rows; tile++) {
    const geometry = windBlockGeometry(manifest.grid, tile), count = geometry.width * geometry.height;
    const parts = sources.map(source => {
      const values = new Float32Array(count * source.length);
      source.forEach((band, b) => {
        const sample = band instanceof Float32Array ? (cell: number) => band[cell]! : readBand(band);
        for (let y = 0; y < geometry.height; y++) for (let x = 0; x < geometry.width; x++) {
          values[b * count + y * geometry.width + x] = sample((geometry.y + y) * manifest.grid.width + geometry.x + x);
        }
      });
      if (!group.terrain) return Buffer.from(packGrid(values, { grid: geometry, fields: manifest.fields }));
      const terrain = Buffer.alloc(values.byteLength);
      values.forEach((value, i) => terrain.writeFloatLE(value, i * 4));
      return terrain;
    });
    const header = Buffer.alloc(16 + parts.length * 4);
    header.write('ZAWCCOL1'); header.writeUInt16LE(geometry.width, 8); header.writeUInt16LE(geometry.height, 10);
    header.writeUInt16LE(parts.length, 12); header.writeUInt16LE(Number(group.terrain), 14);
    parts.forEach((part, i) => header.writeUInt32LE(part.length, 16 + i * 4));
    const raw = Buffer.concat([header, ...parts]);
    if (raw.length > WIND_BLOCK_MAX_BYTES) throw new Error('Wind block exceeds decoded limit');
    const compressed = gzipSync(raw);
    if (compressed.length > WIND_BLOCK_MAX_BYTES || offset + compressed.length > WIND_BLOCK_ARCHIVE_MAX_BYTES) throw new Error('Wind block archive exceeds byte limit');
    const at = HEADER_BYTES + tile * ENTRY_BYTES;
    index.writeUInt32LE(offset, at); index.writeUInt32LE(compressed.length, at + 4);
    index.set(Buffer.from(digest(compressed), 'hex'), at + 8);
    blocks.push(compressed); offset += compressed.length;
  }
  return Uint8Array.from(Buffer.concat([index, ...blocks])).buffer;
}

/** HTTP reads only an authenticated index entry and its precompressed bytes. */
export async function windBlockRange(handle: FileHandle, start: number, length: number, tile: number) {
  const read = async (at: number, size: number) => {
    const bytes = Buffer.alloc(size);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await handle.read(bytes, offset, size - offset, start + at + offset);
      if (!bytesRead) throw new Error('Truncated wind block archive');
      offset += bytesRead;
    }
    return bytes;
  };
  if (length < HEADER_BYTES) throw new Error('Invalid wind block archive');
  const header = await read(0, HEADER_BYTES), count = header.readUInt32LE(12);
  if (header.toString('ascii', 0, 8) !== 'ZAWCBLK1' || !count || count > 1024 ||
    count !== header.readUInt16LE(8) * header.readUInt16LE(10) || HEADER_BYTES + count * ENTRY_BYTES > length) throw new Error('Invalid wind block archive index');
  if (!Number.isInteger(tile) || tile < 0 || tile >= count) throw new HttpError(404, 'Wind block is outside the grid');
  const entry = await read(HEADER_BYTES + tile * ENTRY_BYTES, ENTRY_BYTES), offset = entry.readUInt32LE(0), bytes = entry.readUInt32LE(4);
  if (offset < HEADER_BYTES + count * ENTRY_BYTES || !bytes || bytes > WIND_BLOCK_MAX_BYTES || offset + bytes > length) throw new Error('Invalid wind block archive range');
  return { offset: start + offset, length: bytes, sha256: entry.toString('hex', 8) };
}
