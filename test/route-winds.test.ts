import assert from 'node:assert/strict';
import test from 'node:test';
import { GRID_BELOW_GROUND, GRID_MISSING } from '@zlayer/contracts';
import { gridFixture } from './fixtures/awc-grids';
import { convertValue } from '../src/layers/weather-awc/grids/conversion';
import { blendWind, windAtHeight, windStencil, sampleRouteWindColumns, sampleRouteWindGrid } from '../src/layers/weather-awc/grids/route-wind-sampling';
import type { FlightWindPoint } from '@zlayer/domain';
import { surfaceWindFrame, type NativeManifest, type SourceFrame } from '../src/layers/weather-awc/grids/native-source';

test('spatial interpolation blends complete vectors and renormalizes valid neighboring cells', () => {
  const grid = { projection: 'EPSG:3857' as const, width: 2, height: 2, bounds: [-1, -1, 1, 1] as [number, number, number, number] };
  const middle = windStencil(grid, [0, 0]);
  assert.equal(middle.length, 4);
  const samples = [10, 20, 30, 40].map(eastKt => ({ eastKt, northKt: -10 }));
  const full = blendWind(samples, middle)!, partial = blendWind([samples[0]!, null, samples[2]!, samples[3]!], middle)!;
  assert.ok(Math.abs(full.eastKt - 25) < 1e-10); assert.equal(full.northKt, -10);
  assert.ok(Math.abs(partial.eastKt - 80 / 3) < 1e-10); assert.equal(partial.northKt, -10);
  assert.equal(blendWind([null, null, null, null], middle), null);
  assert.deepEqual(blendWind(samples, windStencil(grid, [-1, 1])), samples[0]);
  assert.deepEqual(windStencil(grid, [1, 0]), []);
});

test('MSL height interpolation preserves vectors across north and exact levels next to missing data', () => {
  assert.deepEqual(windAtHeight(6000, [5000, -10, -20], [7000, 10, -20]), { eastKt: 0, northKt: -20 });
  assert.deepEqual(windAtHeight(5000, [5000, 10, -20], [NaN, NaN, NaN]), { eastKt: 10, northKt: -20 });
  assert.equal(windAtHeight(6000, [5000, 10, -20], [NaN, NaN, NaN]), null);
  assert.equal(windAtHeight(6000, [7000, 10, -20], [5000, 10, -20]), null);
  assert.equal(windAtHeight(9000, [5000, 10, -20], [7000, 10, -20]), null);
});

test('batched queries interpolate forecast time and arbitrary MSL; each source level is loaded once', async () => {
  const manifest = gridFixture('winds').manifest, departure = manifest.runTime;
  const point = (altitudeFt: number, elapsed: number, lon = -120): FlightWindPoint =>
    ({ coordinate: [lon, 37], altitudeFt, time: departure + elapsed });
  const points = [point(6000, 0), point(7000, 17 * 60_000), point(18000, 3600_000),
    point(7000, -1), point(7000, 3 * 3600_000), point(7000, 0, -140), point(7000, 4 * 3600_000 + 1)];
  const stencils = points.map(p => windStencil(manifest.grid, p.coordinate));
  const loads = new Set<SourceFrame>();
  const result = await sampleRouteWindGrid(manifest, points, stencils, undefined, async frame => {
    assert.ok(!loads.has(frame)); loads.add(frame);
    const hour = (frame.validTime - departure) / 3600_000, high = frame.pressureHpa === 700;
    // Deliberately non-ISA heights, including 18,000 MSL.
    const values = [high ? 18000 : 6000, (high ? 30 : 10) + hour * 10, -20, 0];
    return Float32Array.from({ length: manifest.grid.width * manifest.grid.height * 4 }, (_, i) => values[i % 4]!);
  }, new AbortController().signal);
  assert.deepEqual(result[0], { eastKt: 10, northKt: -20 });
  assert.ok(Math.abs(result[1]!.eastKt - (10 + 20 / 12 + 10 * 17 / 60)) < 1e-6);
  assert.deepEqual(result[2], { eastKt: 40, northKt: -20 });
  assert.equal(result[3], null);
  assert.ok(Math.abs(result[4]!.eastKt - (10 + 20 / 12 + 30)) < 1e-6);
  assert.deepEqual(result.slice(5), [null, null]);
  assert.equal(loads.size, 8, 'only the two vertical levels at the four bracketing forecast times');
});

test('a climb and later cruise load only their own altitude/time brackets, two inputs at a time', async () => {
  const base = gridFixture('winds').manifest;
  const manifest = { ...base, frames: base.frames.filter(frame => frame.pressureHpa === 850).flatMap(frame =>
    [1000, 900, 700, 500].map(pressureHpa => ({ ...frame, pressureHpa }))) };
  const points = [{ column: 0, altitudeFt: 1500, time: manifest.runTime + 1800_000 },
    { column: 0, altitudeFt: 12000, time: manifest.runTime + 3 * 3600_000 }];
  const calls: string[] = [];
  let active = 0, peak = 0;
  const result = await sampleRouteWindColumns(manifest, points, async frame => {
    const hour = (frame.validTime - manifest.runTime) / 3600_000, pressure = frame.pressureHpa!;
    calls.push(`${hour}/${pressure}`); peak = Math.max(peak, ++active);
    await new Promise<void>(resolve => setImmediate(resolve)); active--;
    const height = ({ 1000: 0, 900: 3000, 700: 10000, 500: 18000 } as Record<number, number>)[pressure]!;
    return Float32Array.of(height, height / 1000 + hour * 10, -20, 0);
  }, new AbortController().signal);
  assert.deepEqual(result, [{ eastKt: 6.5, northKt: -20 }, { eastKt: 42, northKt: -20 }]);
  assert.deepEqual(calls.sort(), ['0/1000', '0/900', '1/1000', '1/900', '2/500', '2/700', '4/500', '4/700']);
  assert.equal(peak, 2, 'the two forecast hours overlap without an unbounded input fan-out');
});

test('a failed time bracket cancels the other in-flight input', async () => {
  const manifest = gridFixture('winds').manifest;
  const failure = new Error('Forecast unavailable');
  let peer: AbortSignal | undefined;
  await assert.rejects(sampleRouteWindColumns(manifest, [{ column: 0, altitudeFt: 6000, time: manifest.runTime + 1800_000 }],
    async (frame, signal) => {
      if (frame.validTime === manifest.runTime) {
        await new Promise<void>(resolve => setImmediate(resolve));
        throw failure;
      }
      peer = signal;
      return new Promise<Float32Array>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }, new AbortController().signal), failure);
  assert.equal(peer?.aborted, true);
});

test('height and time interpolation precede position blending, including a terrain-masked neighbor', async () => {
  const manifest = gridFixture('winds').manifest;
  const points: FlightWindPoint[] = [{ coordinate: [-120, 37], altitudeFt: 6000, time: manifest.runTime + 1800_000 }];
  const stencils = [[{ cell: 0, weight: .5 }, { cell: 1, weight: .5 }]];
  const loads = new Set<string>();
  const load: Parameters<typeof sampleRouteWindGrid>[4] = async frame => {
    const key = `${frame.validTime}/${frame.pressureHpa}`;
    assert.ok(!loads.has(key)); loads.add(key);
    const high = frame.pressureHpa === 700, hour = (frame.validTime - manifest.runTime) / 3600_000;
    return Float32Array.of(high ? 8000 : 4000, (high ? 30 : 10) + hour * 20, -10, 0,
      high ? 11000 : 5000, (high ? 50 : -10) + hour * 20, 10, 0);
  };
  for (const [terrain, expected] of [
    [[0, 0], { eastKt: 20, northKt: 0 }],
    [[0, 7000], { eastKt: 30, northKt: -10 }],
    [[7000, 7000], null],
  ] as const) {
    loads.clear();
    const heights = Float32Array.from(terrain, ft => ft * .3048);
    assert.deepEqual(await sampleRouteWindGrid(manifest, points, stencils, [heights], load, new AbortController().signal), [expected]);
    assert.equal(loads.size, expected ? 4 : 0);
  }
});

test('surface forecasts fill the low-altitude bracket at each forecast time without extrapolating through terrain or loading for cruise', async () => {
  const base = gridFixture('winds').manifest;
  const manifest: NativeManifest = { ...base, encoding: 'grib2', frames: base.frames.map(frame => ({
    validTime: frame.validTime, altitudeFtMsl: null, pressureHpa: frame.pressureHpa!, records: {}, sources: [],
  })) };
  for (const validTime of new Set(manifest.frames.map(frame => frame.validTime))) manifest.frames.push({
    validTime, altitudeFtMsl: null, heightAglM: 10, records: {}, sources: [],
  });
  const values = (frame: SourceFrame) => {
    const hour = (frame.validTime - manifest.runTime) / 3600_000;
    return surfaceWindFrame(frame) ? Float32Array.of(30, 10 + hour * 20, -10, GRID_MISSING)
      : Float32Array.of(frame.pressureHpa === 850 ? 3000 : 10000, (frame.pressureHpa === 850 ? 50 : 90) + hour * 20, 10, 0);
  };
  const calls = new Set<string>();
  const load: Parameters<typeof sampleRouteWindGrid>[4] = async frame => {
    const key = `${frame.validTime}/${surfaceWindFrame(frame) ? 'surface' : frame.pressureHpa}`;
    assert.ok(!calls.has(key), 'each source is loaded once per batch'); calls.add(key);
    return values(frame);
  };
  const sample = (altitudes: number[], read = load) => sampleRouteWindGrid(manifest,
    altitudes.map(altitudeFt => ({ coordinate: [-120, 37], altitudeFt, time: manifest.runTime + 1800_000 })),
    altitudes.map(() => [{ cell: 0, weight: 1 }]), [Float32Array.of(0)], read, new AbortController().signal);
  const result = await sample([10, 30, 1500, 6000, 0, -1, 18000]);
  assert.deepEqual(result.slice(0, 2), [{ eastKt: 20, northKt: -10 }, { eastKt: 20, northKt: -10 }]);
  assert.ok(Math.abs(result[2]!.eastKt - (20 + 40 * 1470 / 2970)) < 1e-8);
  assert.ok(Math.abs(result[2]!.northKt - (-10 + 20 * 1470 / 2970)) < 1e-8);
  assert.ok(Math.abs(result[3]!.eastKt - (60 + 40 * 3000 / 7000)) < 1e-8);
  assert.deepEqual(result.slice(4), [null, null, null]);
  assert.equal(calls.size, 6);
  calls.clear();
  assert.deepEqual(await sample([6000]), [result[3]]);
  assert.equal(calls.size, 4); assert.ok([...calls].every(key => !key.endsWith('/surface')));
  const shallow = await sample([10, 1500], async frame => surfaceWindFrame(frame) ? values(frame) : new Float32Array(4).fill(GRID_BELOW_GROUND));
  assert.deepEqual(shallow, [{ eastKt: 20, northKt: -10 }, null], 'a surface vector alone cannot fill higher altitudes');
  const underground = { ...manifest, frames: [...manifest.frames, ...manifest.frames.filter(frame => frame.pressureHpa === 850)
    .map(frame => ({ ...frame, pressureHpa: 1000 }))] };
  const valley = await sampleRouteWindGrid(underground, [{ coordinate: [-120, 37], altitudeFt: 3000, time: manifest.runTime }],
    [[{ cell: 0, weight: 1 }]], [Float32Array.of(2600 * .3048)], async frame => {
      assert.notEqual(frame.pressureHpa, 1000, 'one below-ground pressure level ends the downward search');
      return surfaceWindFrame(frame) ? Float32Array.of(2630, 10, -10, GRID_MISSING) : frame.pressureHpa === 850
        ? Float32Array.of(GRID_BELOW_GROUND, GRID_BELOW_GROUND, GRID_BELOW_GROUND, GRID_BELOW_GROUND) : Float32Array.of(4000, 50, 10, 0);
    }, new AbortController().signal);
  assert.ok(Math.abs(valley[0]!.eastKt - (10 + 40 * 370 / 1370)) < 1e-8);
  await assert.rejects(sample([1000], async frame => {
    if (surfaceWindFrame(frame)) throw new Error('Surface forecast unavailable');
    return values(frame);
  }), /Surface forecast unavailable/);
});

test('a rounded 10 m anchor cannot mask the first few feet above actual terrain', async () => {
  const base = gridFixture('winds').manifest, time = base.runTime;
  const manifest: NativeManifest = { ...base, encoding: 'grib2', frames: [
    { validTime: time, altitudeFtMsl: null, pressureHpa: 850, records: {}, sources: [] },
    { validTime: time, altitudeFtMsl: null, heightAglM: 10, records: {}, sources: [] },
  ] };
  const terrain = Float32Array.of(103 * .3048), anchor = convertValue('windHeight', terrain[0]! + 10);
  assert.equal(anchor, 140);
  const points = [102, terrain[0]! / .3048, 104, 107, 140, 141].map(altitudeFt => ({
    coordinate: [-120, 37] as [number, number], altitudeFt, time,
  }));
  const wind = { eastKt: 10, northKt: -10 };
  const values = await sampleRouteWindGrid(manifest, points, points.map(() => [{ cell: 0, weight: 1 }]), [terrain],
    async frame => surfaceWindFrame(frame) ? Float32Array.of(anchor, 10, -10, GRID_MISSING)
      : Float32Array.of(GRID_BELOW_GROUND, GRID_BELOW_GROUND, GRID_BELOW_GROUND, 0), new AbortController().signal);
  assert.deepEqual(values, [null, null, wind, wind, wind, null]);
});

test('many missing columns bridge multiple hours without resampling their neighbors', async () => {
  const manifest = gridFixture('winds').manifest;
  const points = Array.from({ length: 1024 }, (_, column) => ({
    column, altitudeFt: 6000, time: manifest.runTime + (column % 3 + 1) * 3600_000,
  }));
  let loads = 0;
  const result = await sampleRouteWindColumns(manifest, points, async frame => {
    loads++;
    const hour = (frame.validTime - manifest.runTime) / 3600_000;
    return Float32Array.from(points.flatMap(({ column }) => [frame.pressureHpa === 850 ? 4000 : 8000,
      column % 2 && (hour === 1 || hour === 2) ? GRID_MISSING : column + hour, -10, 0]));
  }, new AbortController().signal);
  assert.equal(loads, 8);
  assert.deepEqual(result, points.map(({ column }) => ({ eastKt: column + column % 3 + 1, northKt: -10 })));
});

test('repeated columns bridge a shared outage at individual ETAs and stop at a masked hour', async () => {
  const manifest = gridFixture('winds').manifest, start = manifest.runTime;
  manifest.frames = Array.from({ length: 9 }, (_, h) =>
    ({ ...manifest.frames[0]!, validTime: start + h * 3600_000, pressureHpa: 850 }));
  const points = Array.from({ length: 1024 }, (_, i) => ({
    column: i % 2, altitudeFt: 6000, time: start + (3 + i % 13 / 4) * 3600_000,
  }));
  const hours = new Set<number>();
  const values = await sampleRouteWindColumns(manifest, points, async frame => {
    const hour = (frame.validTime - start) / 3600_000;
    assert.ok(!hours.has(hour));
    hours.add(hour);
    const east = hour === 0 || hour === 8 ? hour : GRID_MISSING;
    return Float32Array.of(6000, east, -10, 0, 6000, hour === 2 ? GRID_BELOW_GROUND : east, -10, 0);
  }, new AbortController().signal);
  assert.equal(hours.size, 9);
  assert.deepEqual(values, points.map(({ column, time }) => column === 1 ? null : { eastKt: (time - start) / 3600_000, northKt: -10 }));
});

test('only tiles with a missing hour search outward, without duplicate loads or extrapolation', async () => {
  const manifest = gridFixture('winds').manifest;
  const points = [1, 1.5, 3, 0, 4].map((hour, i) => ({
    tile: i < 3 ? 0 : 1, column: 0, altitudeFt: 6000, time: manifest.runTime + hour * 3600_000,
  }));
  const loads = new Set<string>();
  const result = await sampleRouteWindColumns(manifest, points, async (frame, _, tile) => {
    const hour = (frame.validTime - manifest.runTime) / 3600_000;
    const key = `${tile}/${hour}/${frame.pressureHpa}`;
    assert.ok(!loads.has(key), key); loads.add(key);
    const height = frame.pressureHpa === 850 ? 4000 : 10000;
    if (tile === 1) return Float32Array.of(hour === 0 || hour === 4 ? NaN : height, 30, -20, 0);
    return Float32Array.of(height, hour === 1 ? GRID_MISSING : hour === 4 ? 90 : 10 + 10 * hour, -20, 0);
  }, new AbortController().signal);
  assert.deepEqual(result, [{ eastKt: 20, northKt: -20 }, { eastKt: 25, northKt: -20 }, { eastKt: 60, northKt: -20 }, null, null]);
  assert.equal(loads.size, 12); // Two levels at four hours on tile 0 and just the two endpoints on tile 1.
});

test('missing intermediate pressure records use valid surrounding heights and vectors', async () => {
  const manifest = gridFixture('winds').manifest;
  manifest.frames.push({ ...manifest.frames[0]!, pressureHpa: 800 });
  const points = [{ column: 0, altitudeFt: 7000, time: manifest.runTime }];
  for (const missing of [Float32Array.of(NaN, NaN, NaN, 0), Float32Array.of(7000, GRID_MISSING, -20, 0)]) {
    const sampled = await sampleRouteWindColumns(manifest, points, async frame => frame.pressureHpa === 800 ? missing
      : frame.pressureHpa === 850 ? Float32Array.of(4000, 10, -20, 0) : Float32Array.of(10000, 40, -20, 0), new AbortController().signal);
    assert.deepEqual(sampled, [{ eastKt: 25, northKt: -20 }]);
  }
});

test('height/terrain bounds stop temporal search, while missing records remain bounded by the forecast horizon', async () => {
  const manifest = gridFixture('winds').manifest;
  const points = [{ column: 0, altitudeFt: 7000, time: manifest.runTime + 3600_000 }];
  for (const high of [NaN, 5000, 6500, GRID_BELOW_GROUND]) {
    let loads = 0;
    const result = await sampleRouteWindColumns(manifest, points, async frame => {
      loads++;
      return Float32Array.of(frame.pressureHpa === 850 ? 6000 : high, 10, -20, 0);
    }, new AbortController().signal);
    assert.deepEqual(result, [null]);
    assert.equal(loads, Number.isNaN(high) ? 4 : 2);
  }
  const controller = new AbortController();
  let loads = 0;
  await assert.rejects(sampleRouteWindColumns(manifest, points, async () => {
    loads++; controller.abort(); return Float32Array.of(NaN, NaN, NaN, 0);
  }, controller.signal), { name: 'AbortError' });
  assert.equal(loads, 1);
});

test('repeated compact cells reuse only identical heights in the same tile and valid hour', async () => {
  const manifest = gridFixture('winds').manifest;
  const points = [[0, 7000, 0], [0, 7000, 0.5], [1, 7000, 0], [0, 7000.1, 0], [0, 7000, 1]] as const;
  const seen = new Set<string>();
  const winds = await sampleRouteWindColumns(manifest, points.map(([tile, altitudeFt, hour]) =>
    ({ tile, column: 0, altitudeFt, time: manifest.runTime + hour * 3600_000 })), async (frame, _, tile) => {
    const hour = (frame.validTime - manifest.runTime) / 3600_000, high = frame.pressureHpa === 700;
    const key = [tile, hour, frame.pressureHpa].join('/');
    assert.ok(!seen.has(key));
    seen.add(key);
    return Float32Array.of(high ? 8000 : 6000, (high ? 20 : 0) + 10 * hour, tile, 0);
  }, new AbortController().signal);
  assert.deepEqual(winds.map(w => [Number(w!.eastKt.toFixed(4)), w!.northKt]), [[10, 0], [15, 0], [10, 1], [10.001, 0], [20, 0]]);
  assert.equal(seen.size, 6);
});
