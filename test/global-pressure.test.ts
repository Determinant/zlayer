import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { isGlobalPressureCatalog, isGlobalPressureArtifact } from '@zlayer/contracts';
import { decodeGlobalPressure } from '../src/layers/weather-awc/grids/grib';
import { globalPressureFrame } from '../src/layers/weather-awc/progs/pressure-time';
import { pressureContours } from '../tools/info-server/pressure-contours';
import { encodeGlobalPressure, prepareGlobalPressure } from '../tools/info-server/pressure-worker';
import { digest } from '../tools/info-server/upstream';
import { pressureFixture } from './fixtures/global-pressure';
import reference from './fixtures/global-pressure/reference.json';

const raw = () => Uint8Array.from(readFileSync(new URL('./fixtures/global-pressure/gfs-20261124-12-f000.grib2', import.meta.url))).buffer;
const identity = { runTime: reference.runTime, lead: 0 };

test('complete GFS global field agrees with independent GDAL values in both hemispheres and longitude ordering', () => {
  const bytes = raw(); assert.equal(digest(new Uint8Array(bytes)), reference.sourceSha256);
  const field = decodeGlobalPressure(bytes, identity);
  assert.deepEqual([field.width, field.height], [1440, 721]);
  const quantized = Buffer.alloc(field.values.length * 4);
  field.values.forEach((v, i) => quantized.writeInt32LE(Math.round(v), i * 4));
  assert.equal(digest(quantized), reference.expectedIntegerPaSha256);
  for (const sample of reference.samples) assert.ok(Math.abs(field.values[sample.row * 1440 + sample.column]! - sample.pressurePa) < 0.01);
  assert.throws(() => decodeGlobalPressure(bytes, { ...identity, lead: 3 }), /identity/);
  assert.throws(() => decodeGlobalPressure(bytes.slice(0, -1), identity), /framing/);
  for (const [section, offset, value] of [[3, 71, 64], [3, 14, 0], [3, 50, 1], [4, 10, 0], [5, 10, 40]]) {
    const bad = raw(), view = new DataView(bad);
    for (let at = 16; at < bad.byteLength - 4; at += view.getUint32(at)) if (view.getUint8(at + 4) === section) {
      view.setUint8(at + offset!, value!); break;
    }
    assert.throws(() => decodeGlobalPressure(bad, identity), /GRIB/);
  }
});

test('pressure isolines wrap globally without adding boundaries and preserve a zonal analytic field', () => {
  const width = 72, height = 37;
  // 1000 hPa at the equator; each 4 hPa corresponds to 20 degrees latitude.
  const values = Float32Array.from({ length: width * height }, (_, i) => 100000 + (90 - Math.floor(i / width) * 5) * 20);
  const lines = pressureContours(values, width, height);
  for (const line of lines) for (const p of line.coordinates) assert.ok(Math.abs(p[1] - (line.pressureHpa - 1000) * 5) < 1e-8);
  for (const level of new Set(lines.map(line => line.pressureHpa))) {
    const parts = lines.filter(line => line.pressureHpa === level);
    const length = parts.reduce((sum, line) => sum + line.coordinates.slice(1).reduce((n, p, i) => n + Math.abs(p[0] - line.coordinates[i]![0]), 0), 0);
    assert.equal(length, 360, `complete latitude circle at ${level}`);
  }
  assert.deepEqual(pressureContours(new Float32Array(12).fill(100000), 4, 3), []);
  assert.throws(() => pressureContours(new Float32Array(12).fill(NaN), 4, 3), /cell/);
});

test('cyclic seam lows close without artificial edges and bilinear saddle connectivity follows the field', () => {
  const values = new Float32Array(8 * 5).fill(100100); values[2 * 8] = 99900;
  const lines = pressureContours(values, 8, 5).filter(line => line.pressureHpa === 1000);
  assert.equal(lines.length, 1, 'the source 0/360 seam is connected before tracing');
  const path = lines[0]!.coordinates;
  assert.deepEqual(path[0], path.at(-1)); assert.equal(path.length, 5);
  assert.ok(path.some(p => p[0] < 0) && path.some(p => p[0] > 0));
  const hasSegment = (field: Float32Array, a: number[], b: number[]) => pressureContours(field, 4, 3)
    .filter(line => line.pressureHpa === 1000).some(line => line.coordinates.some((p, i) => {
      const next = line.coordinates[i + 1];
      const equal = (x: number[] | undefined, y: number[]) => x !== undefined && x[0] === y[0] && x[1] === y[1];
      return equal(p, a) && equal(next, b) || equal(p, b) && equal(next, a);
    }));
  const highConnected = new Float32Array(12).fill(99900);
  highConnected[0] = highConnected[5] = 100300;
  assert.ok(hasSegment(highConnected, [67.5, 90], [90, 67.5]));
  const lowConnected = new Float32Array(12).fill(99700);
  lowConnected[0] = lowConnected[5] = 100100;
  assert.ok(hasSegment(lowConnected, [22.5, 90], [0, 67.5]));
});

test('real GFS contours retain full sampling, bounded date-line segments and authenticated source identity', () => {
  const body = prepareGlobalPressure({ bytes: raw(), runTime: reference.runTime, leadHours: 0,
    source: { url: reference.url, sha256: reference.sourceSha256, range: 'bytes=0-1003456', etag: reference.etag, byteLength: 506441396 } });
  const value: unknown = JSON.parse(new TextDecoder().decode(body)); assert.ok(isGlobalPressureArtifact(value));
  assert.equal(digest(body), 'f6297d6376d33178debcc375500874bde0a6ed69dfb6784d71fa04db529a7bd7', 'allocation changes preserve existing v1 artifact bytes');
  assert.ok(value.lines.some(line => line.coordinates.some(p => p[1] < -60)));
  assert.ok(value.lines.some(line => line.coordinates.some(p => p[1] > 60)));
  assert.ok(value.lines.some(line => line.coordinates.some(p => Math.abs(p[0]) === 180)));
  assert.ok(value.lines.reduce((sum, line) => sum + line.coordinates.length, 0) > 100000, 'geometry is not simplified');
  const invalid = structuredClone(value); invalid.lines[0]!.coordinates = [[179, 0], [-179, 0]];
  assert.equal(isGlobalPressureArtifact(invalid), false);
});

test('pressure preparation bounds graph allocation, output positions, line counts and encoded bytes', () => {
  const checkerboard = (width: number, height: number) => Float32Array.from({ length: width * height },
    (_, i) => (i % width + Math.floor(i / width)) % 2 ? 100100 : 99900);
  assert.throws(() => pressureContours(checkerboard(1440, 721), 1440, 721), /node limit/);
  assert.throws(() => pressureContours(checkerboard(512, 257), 512, 257), /position limit/);
  const lows = Float32Array.from({ length: 300 * 201 }, (_, i) => i % 300 % 3 === 1 && Math.floor(i / 300) % 3 === 1 ? 99900 : 100100);
  assert.throws(() => pressureContours(lows, 300, 201), /line limit/);
  const { files, catalog } = pressureFixture(reference.runTime);
  const value: unknown = JSON.parse(files.get(catalog.frames[0]!.path)!.toString());
  assert.ok(isGlobalPressureArtifact(value));
  assert.deepEqual(encodeGlobalPressure(value), new TextEncoder().encode(JSON.stringify(value)));
  value.lines = Array.from({ length: 20 }, (_, i) => ({ id: String(i), pressureHpa: 1000,
    coordinates: Array.from({ length: 10000 }, () => [-0.0000012345678901234567, 0.0000012345678901234567]) }));
  assert.ok(isGlobalPressureArtifact(value), 'valid geometry can still exceed the encoded-byte budget');
  assert.throws(() => encodeGlobalPressure(value), /byte limit/);
});

test('global pressure catalogs require complete ordered leads and selection never extrapolates beyond native time coverage', () => {
  const { catalog } = pressureFixture(reference.runTime + 4 * 3600_000);
  assert.ok(isGlobalPressureCatalog(catalog));
  assert.equal(globalPressureFrame(catalog, null, catalog.checkedAt)?.leadHours, 3);
  assert.equal(globalPressureFrame(catalog, catalog.runTime + 8 * 3600_000, catalog.checkedAt)?.leadHours, 6);
  assert.equal(globalPressureFrame(catalog, catalog.runTime - 1, catalog.checkedAt), undefined);
  assert.equal(globalPressureFrame(catalog, catalog.frames.at(-1)!.validTime + 1, catalog.checkedAt), undefined);
  assert.equal(globalPressureFrame(catalog, null, catalog.runTime - 1), undefined);
  for (const mutate of [(v: typeof catalog) => v.frames.pop(), (v: typeof catalog) => v.frames.reverse(),
    (v: typeof catalog) => v.frames[0]!.path = '../untrusted.json', (v: typeof catalog) => v.checkedAt = v.runTime - 1]) {
    const bad = structuredClone(catalog); mutate(bad); assert.equal(isGlobalPressureCatalog(bad), false);
  }
});
