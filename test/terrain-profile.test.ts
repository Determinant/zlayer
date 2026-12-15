import assert from 'node:assert/strict';
import test from 'node:test';
import { sampleTerrainProfile } from '../src/layers/terrain/profile-sampling';
import { unproject } from '../src/layers/terrain/geometry';
import type { TerrainProfileQuery } from '../src/layers/terrain/public';
import type { ElevationReader } from '../src/core/terrain/elevation';

const route: TerrainProfileQuery = { halfWidthNm: 1, paths: [{ id: 'leg', startNm: 0, distanceNm: 12,
  coordinates: [[0, 0], [.2, 0]] }] };
const reader: ElevationReader = async tile => {
  const values = new Float32Array(65536).fill(100);
  const size = 256 * 2 ** tile.z;
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const [lon, lat] = unproject([(tile.x * 256 + x + .5) / size, (tile.y * 256 + y + .5) / size]);
    if (Math.abs(lon - .1) < .002 && Math.abs(lat - .05) < .002) values[y * 256 + x] = 4200;
  }
  return values;
};
test('profile bins preserve an off-axis peak, widen monotonically, and avoid spreading it along the route', async () => {
  const narrow = await sampleTerrainProfile(route, reader, new AbortController().signal);
  const wide = await sampleTerrainProfile({ ...route, halfWidthNm: 4 }, reader, new AbortController().signal);
  assert.ok(narrow.length > 0); assert.equal(wide.length, narrow.length);
  assert.ok(narrow.every(bin => bin.elevationFt === 100 && bin.complete));
  assert.ok(wide.some(bin => bin.elevationFt === 4200));
  assert.ok(wide.every((bin, i) => bin.elevationFt! >= narrow[i]!.elevationFt!));
  const beforePeak = wide.filter(bin => bin.startNm > 2 && bin.endNm < 4);
  assert.ok(beforePeak.length > 0);
  assert.ok(beforePeak.every(bin => bin.elevationFt === 100), 'width does not become along-route bin size');
});
test('missing cells remain incomplete even when other cells have known heights', async () => {
  const bins = await sampleTerrainProfile(route, async () => {
    const values = new Float32Array(65536).fill(250); values[0] = NaN; return values.fill(NaN, 30000, 40000);
  }, new AbortController().signal);
  assert.ok(bins.some(bin => !bin.complete && bin.elevationFt === 250), 'partial bins retain their known maximum');
  const missing = await sampleTerrainProfile(route, async () => { throw new Error('offline'); }, new AbortController().signal);
  assert.equal(missing.length, bins.length);
  assert.ok(missing.every(bin => bin.elevationFt === null && !bin.complete));
});
test('profile sampling crosses the dateline using only nearby wrapped tiles', async () => {
  const tiles: { z: number; x: number }[] = [];
  const bins = await sampleTerrainProfile({ halfWidthNm: 1, paths: [{ id: 'dateline', startNm: 12, distanceNm: 12,
    coordinates: [[179.9, 0], [-179.9, 0]] }] }, async tile => {
    tiles.push(tile); return new Float32Array(65536).fill(300);
  }, new AbortController().signal);
  assert.ok(tiles.length > 0);
  assert.ok(tiles.every(({ x, z }) => x < 2 ** z * .002 || x > 2 ** z * .998));
  assert.ok(bins.every(bin => bin.complete && bin.elevationFt === 300));
  assert.equal(bins[0]!.startNm, 12); assert.equal(bins.at(-1)!.endNm, 24);
});

test('25%, 50% and full-width maxima share bins while preserving distinct lateral peaks', async () => {
  const bins = await sampleTerrainProfile({ ...route, halfWidthNm: 4 }, async tile => {
    const values = new Float32Array(65536).fill(100), size = 256 * 2 ** tile.z;
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
      const [lon, lat] = unproject([(tile.x * 256 + x + .5) / size, (tile.y * 256 + y + .5) / size]);
      if (Math.abs(lon - .1) > .002) continue;
      for (const [offset, height] of [[.01, 1800], [.025, 2600], [.05, 4200]]) {
        if (Math.abs(lat - offset!) < .002) values[y * 256 + x] = height!;
      }
    }
    return values;
  }, new AbortController().signal);
  assert.equal(Math.max(...bins.map(bin => bin.inner25.elevationFt!)), 1800);
  assert.ok(bins.every(bin => bin.centerline.complete && bin.centerline.elevationFt === 100), 'AGL uses only cells intersecting the route');
  assert.equal(Math.max(...bins.map(bin => bin.inner50.elevationFt!)), 2600);
  assert.equal(Math.max(...bins.map(bin => bin.elevationFt!)), 4200);
  assert.ok(bins.every(bin => bin.inner25.elevationFt! <= bin.inner50.elevationFt! && bin.inner50.elevationFt! <= bin.elevationFt!));
});

test('unknown outer terrain leaves complete inner corridors usable', async () => {
  const bins = await sampleTerrainProfile({ ...route, halfWidthNm: 4 }, async tile => {
    const values = new Float32Array(65536).fill(200), size = 256 * 2 ** tile.z;
    for (let y = 0; y < 256; y++) {
      const [, lat] = unproject([.5, (tile.y * 256 + y + .5) / size]);
      if (Math.abs(lat) > .045) values.fill(NaN, y * 256, (y + 1) * 256);
    }
    return values;
  }, new AbortController().signal);
  assert.ok(bins.length > 0);
  assert.ok(bins.every(bin => !bin.complete && bin.inner50.complete && bin.inner25.complete));
  assert.ok(bins.every(bin => bin.inner50.elevationFt === 200 && bin.inner25.elevationFt === 200));
  assert.ok(bins.every(bin => bin.centerline.elevationFt === 200 && bin.centerline.complete));
});

test('subdividing a straight path does not smear a peak back to a geometry vertex', async () => {
  const peak: ElevationReader = async tile => {
    const values = new Float32Array(65536).fill(100), size = 256 * 2 ** tile.z;
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
      const [lon, lat] = unproject([(tile.x * 256 + x + .5) / size, (tile.y * 256 + y + .5) / size]);
      if (Math.abs(lon - .15) < .001 && Math.abs(lat) < .001) values[y * 256 + x] = 9000;
    }
    return values;
  };
  const paths = [{ ...route.paths[0]!, coordinates: [[0, 0], [.1, 0], [.2, 0]] as [number, number][] }];
  const whole = await sampleTerrainProfile({ ...route, halfWidthNm: 4 }, peak, new AbortController().signal);
  const split = await sampleTerrainProfile({ halfWidthNm: 4, paths }, peak, new AbortController().signal);
  assert.equal(Math.max(...whole.map(bin => bin.elevationFt!)), 9000);
  assert.deepEqual(split, whole);
  const atJoin = split.filter(bin => bin.startNm >= 5 && bin.endNm <= 7);
  assert.ok(atJoin.length > 0);
  assert.ok(atJoin.every(bin => bin.elevationFt === 100));
  const legs = await sampleTerrainProfile({ halfWidthNm: 4, paths: [
    { id: 'first', startNm: 0, distanceNm: 6, coordinates: [[0, 0], [.1, 0]] },
    { id: 'second', startNm: 6, distanceNm: 6, coordinates: [[.1, 0], [.2, 0]] },
  ] }, peak, new AbortController().signal);
  assert.deepEqual(legs.map(({ pathId: _, ...bin }) => bin), whole.map(({ pathId: _, ...bin }) => bin));
});

test('a narrow band excludes a nearby ridge on a long route without sacrificing source detail', async () => {
  const query: TerrainProfileQuery = { halfWidthNm: 1, paths: [{ id: 'sierra', startNm: 0, distanceNm: 180,
    coordinates: [[-122, 37.5], [-118.22, 37.5]] }] };
  const seen = new Set<string>();
  let active = 0, maximumActive = 0;
  const bins = await sampleTerrainProfile(query, async tile => {
    const key = `${tile.z}/${tile.x}/${tile.y}`;
    assert.ok(!seen.has(key), 'each DEM tile is acquired once for the entire query'); seen.add(key);
    assert.ok(tile.z >= 11, 'a long narrow route must not fall back to overview detail');
    maximumActive = Math.max(maximumActive, ++active);
    await new Promise(resolve => setTimeout(resolve, 0)); active--;
    const size = 256 * 2 ** tile.z, values = new Float32Array(65536).fill(8000);
    // A maximum-height source cell containing a ridge 0.40 NM north of the
    // centerline. Coarse footprints used to pull it into the ±0.25 NM band.
    const ridgeX = Math.floor((-120 + 180) / 360 * size);
    for (let y = 0; y < 256; y++) {
      const [, north] = unproject([.5, (tile.y * 256 + y) / size]);
      const [, south] = unproject([.5, (tile.y * 256 + y + 1) / size]);
      if (south <= 37.5 + .40 / 60 && north >= 37.5 + .40 / 60 && Math.floor(ridgeX / 256) === tile.x) {
        values[y * 256 + ridgeX % 256] = 10000;
      }
    }
    return values;
  }, new AbortController().signal);
  assert.equal(Math.max(...bins.map(bin => bin.elevationFt!)), 10000);
  assert.equal(Math.max(...bins.map(bin => bin.inner50.elevationFt!)), 10000);
  assert.equal(Math.max(...bins.map(bin => bin.inner25.elevationFt!)), 8000);
  assert.ok(maximumActive > 1 && maximumActive <= 4, 'bounded parallel acquisition');
});

test('dense straight subdivisions retain resolution and keep an off-corridor ridge out of the 25% band', async () => {
  const query: TerrainProfileQuery = { halfWidthNm: 1, paths: [{ id: 'leg', startNm: 0, distanceNm: 180,
    coordinates: [[-122, 37.5], [-118.22, 37.5]] }] };
  const zooms = new Set<number>();
  const ridge: ElevationReader = async tile => {
    zooms.add(tile.z);
    const size = 256 * 2 ** tile.z, values = new Float32Array(65536).fill(8000);
    const ridgeX = Math.floor(60 / 360 * size), latitude = 37.5 + .30 / 60;
    for (let y = 0; y < 256; y++) {
      const [, north] = unproject([.5, (tile.y * 256 + y) / size]);
      const [, south] = unproject([.5, (tile.y * 256 + y + 1) / size]);
      if (south <= latitude && north >= latitude && Math.floor(ridgeX / 256) === tile.x) values[y * 256 + ridgeX % 256] = 10000;
    }
    return values;
  };
  const sample = (paths: TerrainProfileQuery['paths']) => sampleTerrainProfile({ ...query, paths }, ridge, new AbortController().signal);
  const whole = await sample(query.paths);
  const resolution = [...zooms];
  assert.equal(resolution.length, 1); assert.ok(resolution[0]! >= 11);
  zooms.clear();
  const coordinates: [number, number][] = Array.from({ length: 1001 }, (_, i) => [-122 + 3.78 * i / 1000, 37.5]);
  const divided = await sample([{ ...query.paths[0]!, coordinates }]);
  assert.deepEqual(divided, whole);
  assert.deepEqual([...zooms], resolution); zooms.clear();
  const legs = await sample(coordinates.slice(1).map((to, i) => ({ id: String(i), startNm: i * .18,
    distanceNm: .18, coordinates: [coordinates[i]!, to] })));
  assert.deepEqual([...zooms], resolution, 'vertices and leg boundaries cannot spend the budget on redundant caps');
  for (const bins of [whole, divided, legs]) {
    assert.equal(Math.max(...bins.map(bin => bin.elevationFt!)), 10000);
    assert.equal(Math.max(...bins.map(bin => bin.inner25.elevationFt!)), 8000);
    assert.ok(bins.every(bin => bin.complete && bin.centerline.complete));
  }
});

test('straight joins preserve distinct distance scales and disconnected endpoints', async () => {
  const paths: TerrainProfileQuery['paths'] = [
    { id: 'first', startNm: 0, distanceNm: 6, coordinates: [[0, 0], [.1, 0]] },
    { id: 'second', startNm: 6, distanceNm: 60, coordinates: [[.1, 0], [.2, 0]] },
    { id: 'gap', startNm: 80, distanceNm: 6, coordinates: [[.2, 0], [.3, 0]] },
  ];
  const bins = await sampleTerrainProfile({ halfWidthNm: 1, paths }, async tile => {
    const values = new Float32Array(65536).fill(100), size = 256 * 2 ** tile.z;
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
      const [lon, lat] = unproject([(tile.x * 256 + x + .5) / size, (tile.y * 256 + y + .5) / size]);
      if (Math.abs(lon - .15) < .001 && Math.abs(lat) < .001) values[y * 256 + x] = 9000;
    }
    return values;
  }, new AbortController().signal);
  const peaks = bins.filter(bin => bin.elevationFt === 9000);
  assert.ok(peaks.length > 0);
  assert.ok(peaks.every(bin => bin.pathId === 'second' && bin.startNm > 34 && bin.endNm < 38));
  assert.ok(bins.every(bin => bin.endNm <= 66 || bin.startNm >= 80));
});

test('cancellation avoids acquisition when pre-aborted and interrupts warm numeric work', async () => {
  await assert.rejects(sampleTerrainProfile(route, async () => assert.fail('pre-aborted work must not acquire tiles'),
    AbortSignal.abort()), { name: 'AbortError' });
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reads = 0;
  const tile = new Float32Array(65536).fill(100);
  try {
    await assert.rejects(sampleTerrainProfile({ halfWidthNm: 8, paths: [{ id: 'long', startNm: 0, distanceNm: 180,
      coordinates: [[-122, 37.5], [-118.22, 37.5]] }] }, async () => {
      // A warm reader resolves in a microtask. Abort can run only once the
      // sampler yields to the event loop, with no wall-clock delay assumption.
      if (reads++ === 0) timer = setTimeout(() => controller.abort(), 0);
      return tile;
    }, controller.signal), { name: 'AbortError' });
    assert.ok(reads > 0);
  } finally { clearTimeout(timer); }
});

test('a bend retains the outside round-join terrain without extending it along either leg', async () => {
  const bins = await sampleTerrainProfile({ halfWidthNm: 1, paths: [{ id: 'turn', startNm: 0, distanceNm: 12,
    coordinates: [[-.1, 0], [0, 0], [0, .1]] }] }, async tile => {
    const size = 256 * 2 ** tile.z, values = new Float32Array(65536).fill(100);
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
      const [lon, lat] = unproject([(tile.x * 256 + x + .5) / size, (tile.y * 256 + y + .5) / size]);
      if (Math.abs(lon - .01) < .001 && Math.abs(lat + .01) < .001) values[y * 256 + x] = 9000;
    }
    return values;
  }, new AbortController().signal);
  const peaks = bins.filter(bin => bin.elevationFt === 9000);
  assert.ok(peaks.length > 0, 'terrain in the outside join sector still participates');
  assert.ok(peaks.every(bin => bin.startNm >= 5.75 && bin.endNm <= 6.25));
  assert.ok(bins.every(bin => bin.complete && bin.inner50.elevationFt === 100));
});
