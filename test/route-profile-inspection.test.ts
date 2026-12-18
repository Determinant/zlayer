import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateFlightProfile, createRouteResolver, distanceNm, interpolateProfileAltitude, type FlightProfile } from '@zlayer/domain';
import { createProfileInspector, profileTransitions } from '../src/layers/routes/profile-inspection';
import type { TerrainProfile, TerrainProfileBin } from '../src/layers/terrain/public';

const base = calculateFlightProfile(createRouteResolver([])('000000N0000000E 000000N0010000E'));
const flight = (path: { distanceNm: number; altitudeFt: number }[]): FlightProfile => ({ ...base,
  legs: [{ ...base.legs[0]!, startNm: 0, endNm: 10, coordinates: [[0, 0], [1, 0]], path }] });
const bin = (startNm: number, endNm: number, elevationFt: number | null, complete = elevationFt !== null): TerrainProfileBin => ({
  pathId: 'leg', startNm, endNm, elevationFt, complete,
  inner50: { elevationFt: elevationFt === null ? null : elevationFt - 500, complete },
  inner25: { elevationFt: elevationFt === null ? null : elevationFt - 1000, complete },
  centerline: { elevationFt: 0, complete: true },
});
const ground = (...bins: TerrainProfileBin[]): TerrainProfile => ({ bins, halfWidthNm: 4, sourceKey: 'test' });

test('phase markers follow the solved path across fixes and stop at unsolved legs', () => {
  const point = (distanceNm: number, altitudeFt: number) => ({ distanceNm, altitudeFt });
  const profile = flight([point(0, 0), point(3, 5000)]);
  const leg = profile.legs[0]!;
  profile.legs.push({ ...leg, path: [point(3, 5000), point(5, 5000), point(10, 0)] });
  assert.deepEqual(profileTransitions(profile), [{ ...point(3, 5000), label: 'TOC' }, { ...point(5, 5000), label: 'TOD' }]);
  profile.legs[1]!.path.splice(1, 1);
  assert.deepEqual(profileTransitions(profile), [{ ...point(3, 5000), label: 'TOC/TOD' }]);
  profile.legs.splice(1, 0, { ...leg, path: [] });
  assert.deepEqual(profileTransitions(profile), []);
});

test('inspection uses the chosen distance, interpolated climb/descent and three local terrain bands, including endpoints', () => {
  const inspect = createProfileInspector(flight([{ distanceNm: 0, altitudeFt: 0 }, { distanceNm: 4, altitudeFt: 6000 }, { distanceNm: 10, altitudeFt: 3000 }]));
  const terrain = ground(bin(0, 4, 2000), bin(4, 10, 4000));
  const climb = inspect(2, terrain)!;
  const climbFt = interpolateProfileAltitude(0, 6000, .5);
  assert.equal(climb.altitudeFt, climbFt);
  assert.deepEqual(climb.bands.map(band => band.clearanceFt), [climbFt - 2000, climbFt - 1500, climbFt - 1000]);
  assert.ok(distanceNm(climb.coordinate, [.2, 0]) < 1e-9);
  assert.equal(inspect(4, terrain)!.altitudeFt, 6000);
  assert.equal(inspect(7, terrain)!.altitudeFt, interpolateProfileAltitude(6000, 3000, .5));
  assert.deepEqual(inspect(0, terrain)!.bands.map(band => band.clearanceFt), [-2000, -1500, -1000]);
  assert.deepEqual(inspect(10, terrain)!.bands.map(band => band.clearanceFt), [-1000, -500, 0]);
  for (const nm of [-1, 11, NaN, Infinity]) assert.equal(inspect(nm, terrain), undefined);
});

test('missing and partial terrain remain local; unknown flight altitude is never invented', () => {
  const profile = flight([{ distanceNm: 0, altitudeFt: 5000 }, { distanceNm: 10, altitudeFt: 5000 }]);
  const inspect = createProfileInspector(profile);
  const terrain = ground(bin(0, 2, null), { ...bin(2, 5, 4000, false), inner25: { elevationFt: 2000, complete: true } }, bin(6, 10, 2000));
  const partial = inspect(3, terrain)!;
  assert.deepEqual(partial.bands, [{ percent: 100, clearanceFt: 1000, complete: false },
    { percent: 50, clearanceFt: 1500, complete: false }, { percent: 25, clearanceFt: 3000, complete: true }]);
  assert.ok(inspect(8, terrain)!.bands.every(band => band.complete));
  for (const sample of [inspect(1, terrain), inspect(5.5, terrain), inspect(3)]) {
    assert.ok(sample!.coordinate); assert.equal(sample!.terrainFt, null);
    assert.ok(sample!.bands.every(band => band.clearanceFt === null));
  }
  const unknown = createProfileInspector({ ...profile, legs: [{ ...profile.legs[0]!, path: [], estimated: true }] })(3, terrain)!;
  assert.equal(unknown.altitudeFt, null); assert.equal(unknown.estimated, true);
  assert.ok(unknown.bands.every(band => band.clearanceFt === null));
});

test('map correspondence follows bends, repeated hold positions and wrapped longitudes on the same distance axis', () => {
  const profile = flight([{ distanceNm: 0, altitudeFt: 5000 }, { distanceNm: 10, altitudeFt: 5000 }]);
  const leg = profile.legs[0]!;
  for (const coordinates of [
    [[0, 0], [1, 0], [1, 1]],
    [[0, 0], [0, 0], [1, 0], [0, 0]],
    [[179, 0], [-179, 0], [179, 0]],
  ] as typeof leg.coordinates[]) {
    const inspect = createProfileInspector({ ...profile, legs: [{ ...leg, coordinates, hold: true }] });
    assert.ok(distanceNm(inspect(0)!.coordinate, coordinates[0]!) < 1e-8);
    assert.ok(distanceNm(inspect(5)!.coordinate, coordinates.at(-2)!) < 1e-8);
    assert.ok(distanceNm(inspect(10)!.coordinate, coordinates.at(-1)!) < 1e-8);
    assert.ok(distanceNm(inspect(2.5)!.coordinate, coordinates[0]!) > 1);
  }
  const gap = createProfileInspector({ ...profile, legs: [{ ...leg, endNm: 4 }, { ...leg, startNm: 6 }] });
  assert.equal(gap(5), undefined);
});
