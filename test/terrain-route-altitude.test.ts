import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateFlightProfile, createRouteResolver, DEFAULT_ROUTE_PROFILE, profilePointKey } from '@zlayer/domain';
import { createProfileInspector } from '../src/layers/routes/profile-inspection';
import { clearanceBand } from '../src/layers/terrain/clearance';
import { paintTerrain } from '../src/layers/terrain/contours';
import { project, routeSegments, segmentsForTile, type Point, type Segment } from '../src/layers/terrain/geometry';
import { labelAltitude, profileForTile, routeAltitudeSegments, type RouteAltitudeSegment } from '../src/layers/terrain/route-altitude';

const resolve = createRouteResolver([]);
const aircraft = { id: 'test', name: 'Test', cruiseTasKt: 120,
  climb: { cruise: { iasKt: 100, rateFpm: 500 } }, descent: { iasKt: 105, rateFpm: 500 } };

test('Route clearance follows the NavLog path on climb, overridden cruise and descent', () => {
  // KSNA AHEIM KPMD KBFL, rounded to whole seconds.
  const plan = resolve('334032N1175206W 334913N1175443W 343746N1180504W 352602N1190328W');
  const [a, b, c, d] = plan.waypoints.map(profilePointKey);
  const profile = calculateFlightProfile(plan, { ...DEFAULT_ROUTE_PROFILE, aircraft, cruiseAltitudeFt: 7500,
    crossings: [{ point: a!, relation: 'at', altitudeFt: 56 }, { point: d!, relation: 'at', altitudeFt: 510 }],
    legs: [{ from: b!, to: c!, altitudeFt: 9500 }, { from: c!, to: d!, altitudeFt: 9500 }] });
  const inspect = createProfileInspector(profile);
  const segments = routeSegments([plan]), flight = routeAltitudeSegments(profile);
  const at = labelAltitude(flight, segments);
  assert.equal(inspect(43.13)!.altitudeFt, 9500);
  for (let nm = 0; nm <= 126; nm += .25) {
    const point = inspect(nm)!;
    assert.ok(Math.abs(at(point.coordinate)! - point.altitudeFt!) < 1e-6, `at ${nm} NM`);
  }
  const [x, y] = project(inspect(43.13)!.coordinate);
  const tile = { z: 13, x: Math.floor(x * 8192), y: Math.floor(y * 8192) };
  const paint = (height: number) => paintTerrain(new Float32Array([height]), tile, segmentsForTile(tile, segments),
    500, 1, profileForTile(tile, flight)).pixels[0];
  assert.equal(paint(7113), 0, '9,500 minus the 7,500 ft band top is unshaded');
  assert.equal(paint(7979), clearanceBand(1500), 'the next higher band is green');
});

test('nearest route altitude wraps, follows solved estimates and leaves unsolved or unprofiled segments unknown', () => {
  const plan = resolve('000000N1790000E UNKNOWN 000000N1790000W');
  const profile = calculateFlightProfile(plan, { ...DEFAULT_ROUTE_PROFILE, aircraft, cruiseAltitudeFt: 7500 });
  assert.equal(profile.legs[0]!.estimated, true);
  const segments = routeSegments([plan]), flight = routeAltitudeSegments(profile);
  const at = labelAltitude(flight, segments);
  assert.equal(at([179.95, .05]), 7500);
  assert.equal(at([-179.95, .05]), 7500);
  const gap = routeAltitudeSegments({ ...profile, legs: [{ ...profile.legs[0]!, path: [], reachablePath: profile.legs[0]!.path }] });
  assert.equal(labelAltitude(gap, segments)([179.95, .05]), null);
  const extension: Segment = [project([179.9, .04]), project([179.99, .04])];
  assert.equal(labelAltitude(flight, [...segments, extension])([179.95, .05]), null);
});

test('coincident passes compare the lower altitude, including off-center colors and labels', () => {
  const line: Segment = [project([0, 0]), project([.2, 0])];
  const pass = (altitudeFt: number): RouteAltitudeSegment => ({ line, startNm: 0, endNm: 12,
    path: [{ distanceNm: 0, altitudeFt }, { distanceNm: 12, altitudeFt }] });
  const flight = [pass(9500), pass(7500)];
  const coordinate: Point = [.02, -.02];
  assert.equal(labelAltitude(flight, [line])(coordinate), 7500);
  const paint = (profile: RouteAltitudeSegment[]) => paintTerrain(new Float32Array([7113]),
    { x: 4096, y: 4096, z: 13 }, [line], 500, 1, profile).pixels[0];
  assert.equal(paint(flight), clearanceBand(0));
  const gap = [...flight, { ...pass(9000), path: [] }];
  assert.equal(paint(gap), 0);
  assert.equal(labelAltitude(gap, [line])(coordinate), null);
});
