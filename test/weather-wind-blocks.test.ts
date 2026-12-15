import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AWC_GRID_FIELDS, GRID_MISSING, GRID_BELOW_GROUND, GRID_OUTSIDE, GRID_UNKNOWN } from '@zlayer/contracts';
import { packGrid, unpackGrid, readBand } from '../src/layers/weather-awc/grids/packed';
import { decodeWindBlock, windBlockGeometry, type WindBlockGroup } from '../src/layers/weather-awc/grids/wind-blocks';
import { prepareWindBlocks, windBlockRange } from '../tools/info-server/wind-blocks';
import { digest } from '../tools/info-server/upstream';
import type { NativeManifest } from '../src/layers/weather-awc/grids/native-source';

test('regional vertical blocks preserve every source value and edge cell, with authenticated bounded file slices', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'zlayer-wind-blocks-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const grid = { projection: 'EPSG:3857' as const, width: 130, height: 129, bounds: [-126, 22, -65, 51] as [number, number, number, number] };
  const manifest = { grid, fields: [...AWC_GRID_FIELDS.winds] };
  const group: WindBlockGroup = { terrain: false, frames: Array.from({ length: 4 }, (_, i) => ({ validTime: 0, altitudeFtMsl: null, pressureHpa: 800 - i * 25, sources: [], records: {} })) };
  const count = grid.width * grid.height;
  const sentinels = [GRID_MISSING, GRID_BELOW_GROUND, GRID_OUTSIDE, GRID_UNKNOWN];
  const inputs = group.frames.map((_, level) => {
    const values = Float32Array.from({ length: count * 4 }, (_, index) => {
      const cell = index % count, band = Math.floor(index / count);
      if (cell % 197 === 0) return sentinels[Math.floor(cell / 197) % 4]!;
      return band === 0 ? 5000 + level * 1000 + cell % 50 * 10 : (band - 2) * 10 + level + cell % 19 / 10;
    });
    const buffer = packGrid(values, manifest);
    return { compressed: Uint8Array.from(gzipSync(new Uint8Array(buffer))).buffer, bands: unpackGrid(buffer, manifest) };
  });
  const reads: number[] = [];
  const archive = await prepareWindBlocks(manifest, group, async index => { reads.push(index); return inputs[index]!.compressed; });
  assert.deepEqual(reads, [0, 1, 2, 3], 'each already prepared plane is read once');
  const path = join(directory, 'blocks'); await writeFile(path, new Uint8Array(archive));
  const handle = await open(path, 'r'); t.after(() => handle.close());
  for (let tile = 0; tile < 4; tile++) {
    const range = await windBlockRange(handle, 0, archive.byteLength, tile);
    const compressed = archive.slice(range.offset, range.offset + range.length);
    assert.equal(digest(new Uint8Array(compressed)), range.sha256);
    const geometry = windBlockGeometry(grid, tile);
    const block = await decodeWindBlock(compressed, geometry, manifest.fields, 4, false);
    for (let level = 0; level < 4; level++) for (let band = 0; band < 4; band++) {
      const actual = readBand(block.levels[level]![band]!), expected = readBand(inputs[level]!.bands[band]!);
      for (let y = 0; y < geometry.height; y++) for (let x = 0; x < geometry.width; x++) {
        assert.equal(actual(y * geometry.width + x), expected((geometry.y + y) * grid.width + geometry.x + x));
      }
    }
    await assert.rejects(decodeWindBlock(compressed, geometry, manifest.fields, 3, false), /header/);
    await assert.rejects(decodeWindBlock(compressed, { ...geometry, width: geometry.width + 1 }, manifest.fields, 4, false), /header/);
  }
  await assert.rejects(windBlockRange(handle, 0, archive.byteLength, 4), { status: 404 });
  const corrupt = new Uint8Array(archive.slice(0)); new DataView(corrupt.buffer).setUint32(16, archive.byteLength, true);
  await writeFile(path, corrupt);
  await assert.rejects(windBlockRange(handle, 0, archive.byteLength, 0), /range/);
});

test('regional terrain keeps missing values and metre precision independently of pressure fields', async () => {
  const grid: NativeManifest['grid'] = { projection: 'EPSG:3857', width: 130, height: 2, bounds: [-126, 22, -65, 51] };
  const manifest = { grid, fields: [...AWC_GRID_FIELDS.winds] };
  const raw = new ArrayBuffer(168 + grid.width * grid.height * 4), view = new DataView(raw);
  view.setUint32(0, 1, true); new Uint8Array(raw, 4, 162).fill('a'.charCodeAt(0));
  for (let i = 0; i < grid.width * grid.height; i++) view.setFloat32(168 + i * 4, i === 129 ? NaN : -100.125 + i, true);
  const archive = await prepareWindBlocks(manifest, { terrain: true, frames: [{} as NativeManifest['frames'][number]] },
    async () => Uint8Array.from(gzipSync(new Uint8Array(raw))).buffer);
  const index = new DataView(archive), start = index.getUint32(56, true), bytes = index.getUint32(60, true);
  const block = await decodeWindBlock(archive.slice(start, start + bytes), windBlockGeometry(grid, 1), manifest.fields, 1, true);
  assert.deepEqual([...block.terrain!], [27.875, NaN, 157.875, 158.875]);
});
