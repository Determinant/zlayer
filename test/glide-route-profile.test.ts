import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateFlightProfile, createRouteResolver, DEFAULT_ROUTE_PROFILE, distanceNm, profilePointKey,
  type FlightProfile } from '@zlayer/domain';
import { project, type Point } from '../src/core/geo/route-corridor';
import { createProfileInspector } from '../src/layers/routes/profile-inspection';
import { RouteAltitudeIndex, routeAltitudeSegments, type RouteAltitudeSegment } from '../src/layers/glide/route-altitude';
import { GlidePlanner } from '../src/layers/glide/planner';
import { boundsViewport } from '../src/layers/glide/coverage';
import { containsPoint } from '../src/layers/glide/landing-geometry';
import { FEET_PER_NM, glideAirport } from '../src/layers/glide/airports';
import type { GlideAreas, GlideRequest } from '../src/layers/glide/types';

const resolve = createRouteResolver([]);
const aircraft = { id: 'test', name: 'Test', cruiseTasKt: 120, climb: { cruise: { iasKt: 100, rateFpm: 500 } }, descent: { iasKt: 100, rateFpm: 500 } };

test('Glide follows the solved climb, manual leg/fix constraints and descent, using NavLog interpolation', () => {
  const plan = resolve('000000N0000000E 000000N0000300E 000000N0013000E 000000N0030000E');
  const intent = { ...DEFAULT_ROUTE_PROFILE, cruiseAltitudeFt: 11500, crossings: [
    { point: profilePointKey(plan.waypoints[0]!), relation: 'at' as const, altitudeFt: 0 },
    { point: profilePointKey(plan.waypoints.at(-1)!), relation: 'at' as const, altitudeFt: 0 },
  ], legs: [{ from: profilePointKey(plan.waypoints[1]!), to: profilePointKey(plan.waypoints[2]!), altitudeFt: 7500 }] };
  for (const descent of [aircraft.descent, { tasKt: 100, rateFpm: 500 }]) {
    const profile = calculateFlightProfile(plan, { ...intent, aircraft: { ...aircraft, descent } });
    const inspect = createProfileInspector(profile), index = new RouteAltitudeIndex(routeAltitudeSegments(profile));
    assert.ok(profile.points[1]!.altitudeFt! < 1000, 'the short first leg cannot reach cruise');
    for (let nm = 0; nm <= profile.legs.at(-1)!.endNm; nm += .17) {
      const expected = inspect(nm)!;
      assert.ok(Math.abs(index.altitudeAt(project(expected.coordinate))! - expected.altitudeFt!) < 1e-6);
    }
    assert.equal(index.altitudeAt(project([0, 0])), 0);
    assert.equal(index.altitudeAt(project([3, 0])), 0);
    assert.equal(index.altitudeAt(project([0, 1])), null, 'off-corridor positions do not borrow route altitude');
  }
});

test('spatial lookup bounds cell heights, handles turns/date-line crossings, and retains unresolved or overlapping passes', () => {
  const plan = calculateFlightProfile(resolve('000000N1790000E 000000N1790000W'));
  const leg = { ...plan.legs[0]!, coordinates: [[179, 0], [-179, 0]] as Point[], startNm: 0, endNm: 120,
    path: [{ distanceNm: 0, altitudeFt: 1000 }, { distanceNm: 120, altitudeFt: 11000 }] };
  const profile: FlightProfile = { ...plan, legs: [leg] };
  const index = new RouteAltitudeIndex(routeAltitudeSegments(profile));
  const inspect = createProfileInspector(profile);
  for (const nm of [0, 30, 60, 90, 120]) {
    const sample = inspect(nm)!;
    assert.ok(Math.abs(index.altitudeAt(project(sample.coordinate))! - sample.altitudeFt!) < 1e-6);
    const p = project(sample.coordinate), radius = .00001, floor = index.altitudeAt(p, radius)!;
    for (let angle = 0; angle < Math.PI * 2; angle += .2) {
      const actual = index.altitudeAt([p[0] + radius * Math.cos(angle), p[1] + radius * Math.sin(angle)])!;
      assert.ok(floor <= actual + 1e-7, 'the cell bound never exceeds any point height');
    }
  }
  const lower = { ...leg, path: leg.path.map(p => ({ ...p, altitudeFt: 800 })) };
  assert.equal(new RouteAltitudeIndex(routeAltitudeSegments({ ...profile, legs: [leg, lower] })).altitudeAt(project([180, 0])), 800);
  for (const gap of [{ ...lower, path: [] }, { ...lower, estimated: true }]) {
    assert.equal(new RouteAltitudeIndex(routeAltitudeSegments({ ...profile, legs: [leg, gap] })).altitudeAt(project([180, 0])), null);
  }
  const bent = { ...leg, coordinates: [[0, 0], [0, 1], [1, 1], [1, 1]] as Point[] };
  const bentProfile = { ...profile, legs: [bent] }, at = createProfileInspector(bentProfile);
  const bentIndex = new RouteAltitudeIndex(routeAltitudeSegments(bentProfile));
  for (const nm of [10, 50, 70, 110]) {
    const p = at(nm)!; assert.ok(Math.abs(bentIndex.altitudeAt(project(p.coordinate))! - p.altitudeFt!) < 1e-6);
  }
});

const segment = (from: number, to: number, fromFt: number | null, toFt = fromFt): RouteAltitudeSegment =>
  ({ line: [project([from, 0]), project([to, 0])], fromFt, toFt });
const airport = glideAirport({ type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] },
  properties: { kind: 'landing-facility', faaId: 'TEST', facilityType: 'AIRPORT', elevationFt: 0,
    runways: [{ id: '09/27', lengthFt: 3000, surface: 'ASPH' }] } })!;
function request(routeProfile: RouteAltitudeSegment[]): GlideRequest {
  return { id: 1, airports: [airport], altitude: 8000, ownshipAltitude: 5000, pointAltitude: 6000, ratio: 8,
    viewport: boundsViewport([-.25, -.25, .25, .25]), segments: routeProfile.map(s => s.line), routeProfile,
    ownship: [.01, .01], point: [.02, .02], sources: [], sourceKey: 'flat', base: '', tileUrl: '' };
}
const covered = (areas: GlideAreas, point: Point) => areas.features.some(f =>
  f.geometry.coordinates.some(p => containsPoint(point, p as [number, number][][])));

test('variable-height coverage preserves separate reachable islands and updates below an unchanged maximum without rereading terrain', async t => {
  let reads = 0;
  const planner = new GlidePlanner(async () => { reads++; return new Float32Array(65536); });
  const signal = new AbortController().signal;
  const route = [segment(-.03, 0, 1000), segment(0, .04, 1000, 500), segment(.04, .1, 500, 8000), segment(.1, .2, 8000)];
  const start = performance.now(), first = await planner.calculate(request(route), signal), firstReads = reads;
  const coldMs = performance.now() - start;
  assert.equal(first.incomplete, false);
  assert.ok(covered(first.areas, [0, 0]));
  assert.equal(covered(first.areas, [.04, 0]), false, 'low middle section cannot glide back');
  assert.ok(covered(first.areas, [.1, 0]), 'a higher distant section can still reach the airport');
  assert.ok(first.areas.features[0]!.geometry.coordinates.length >= 2, 'coverage cannot join across the unreachable section');
  const index = new RouteAltitudeIndex(route);
  for (const p of first.areas.features.flatMap(f => f.geometry.coordinates.flat(2))) {
    const height = index.altitudeAt(project(p as Point));
    const needed = 500 + distanceNm([0, 0], p as Point) * FEET_PER_NM / 8;
    assert.ok(height !== null && height >= needed, 'every drawn boundary respects the independent flat-ground glide equation');
  }
  const higher = [segment(-.03, 0, 1000), segment(0, .04, 1000, 7000), segment(.04, .1, 7000, 8000), route[3]!];
  const warmStart = performance.now(), changed = await planner.calculate(request(higher), signal), warmMs = performance.now() - warmStart;
  assert.ok(covered(changed.areas, [.04, 0]));
  assert.equal(reads, firstReads); assert.equal(changed.work.terrainCells, 0); assert.equal(changed.work.profilesBuilt, 0);
  assert.strictEqual(changed.point, first.point); assert.strictEqual(changed.ownship, first.ownship);
  const cached = await planner.calculate(request(higher), signal);
  assert.strictEqual(cached.areas, changed.areas); assert.equal(cached.work.profilesReused, 0);
  const gap = await planner.calculate(request([higher[0]!, higher[1]!, segment(.04, .1, null), higher[3]!]), signal);
  assert.equal(covered(gap.areas, [.07, 0]), false);
  t.diagnostic(`One airport variable profile: ${coldMs.toFixed(1)} ms cold / ${warmMs.toFixed(1)} ms edit, ${firstReads} tile reads, no additional reads on edit.`);
});

test('variable-height return paths account for intervening ridges and stop at missing terrain', async () => {
  const signal = new AbortController().signal;
  const planner = new GlidePlanner(async tile => {
    const values = new Float32Array(65536), size = 256 * 2 ** tile.z;
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
      const longitude = ((tile.x * 256 + x + .5) / size - .5) * 360;
      values[y * 256 + x] = longitude >= .045 && longitude <= .055 ? 3000 : 0;
    }
    return values;
  });
  const route = (height: number) => [segment(0, .1, height), segment(.1, .2, height, 8000)];
  const high = await planner.calculate(request(route(6500)), signal);
  assert.ok(covered(high.areas, [.1, 0]));
  const low = await planner.calculate(request(route(4800)), signal);
  assert.equal(covered(low.areas, [.1, 0]), false, 'the same endpoint clears flat ground but cannot clear the ridge on return');
  const missing = await new GlidePlanner(async () => { throw new Error('missing'); }).calculate(request(route(6500)), signal);
  assert.equal(missing.areas.features.length, 0); assert.equal(missing.incomplete, true);
});
