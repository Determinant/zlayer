import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { isTerminalProceduresData } from '@zlayer/contracts';
import { createRouteResolver, geographicMidpoint } from '@zlayer/domain';
import { Hsi } from '../src/layers/ahrs/hsi';
import { hsiLegs, legGuidance, nearestLeg, type HsiLeg } from '../src/layers/ahrs/navigation';
import { Ahrs } from '../src/layers/ahrs/estimator/ahrs';
import { G } from '../src/layers/ahrs/estimator/math';
import type { AhrsSnapshot } from '../src/layers/ahrs/layer';
import { isMagneticModel } from '../src/core/geo/magnetic-model';

const east: HsiLeg = { key: 'east', from: 'A', to: 'B', start: [0, 0], end: [2, 0] };
const north: HsiLeg = { key: 'north', from: 'B', to: 'C', start: [2, 0], end: [2, 2] };
const near = (actual: number, expected: number, tolerance = .001) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

test('HSI shows route course and distance, with the CDI on the side of the desired path', () => {
  const centered = legGuidance(east, [1, 0])!;
  near(centered.course, 90); near(centered.crossTrackNm, 0);
  near(centered.distanceNm, 60.04046); near(centered.deviation, 0);
  assert.equal(centered.from, false);
  const left = legGuidance(east, [1, .01])!, right = legGuidance(east, [1, -.01])!;
  assert.ok(left.crossTrackNm < 0); assert.ok(left.deviation > 0, 'aircraft left of course: needle right');
  assert.ok(right.crossTrackNm > 0); assert.ok(right.deviation < 0, 'aircraft right of course: needle left');
  near(left.deviation, .6004046 / 2);
  assert.equal(legGuidance(east, [1, -1])!.deviation, -1, 'deviation pegs at full scale');
  assert.equal(legGuidance(east, [3, 0])!.from, true, 'passed waypoint is FROM');
});

test('nearest leg uses distance to the segment and resolves a shared waypoint using track', () => {
  assert.equal(nearestLeg([east, north], [1, .01], 90)!.leg.key, 'east');
  assert.equal(nearestLeg([east, north], [2.01, 1], 0)!.leg.key, 'north');
  assert.equal(nearestLeg([east, north], [2, 0], 0)!.leg.key, 'north');
  assert.equal(nearestLeg([east, north], [2, 0], 90)!.leg.key, 'east');
  const after = { ...east, key: 'after', start: [2, 0] as const, end: [4, 0] as const };
  assert.equal(nearestLeg([east, after], [3, 0], 90)!.leg.key, 'after', 'not an infinitely extended old course');
  assert.equal(nearestLeg([], [0, 0], 0), null);
});

test('great-circle guidance crosses the dateline and updates local course at high latitude', () => {
  const dateline = { ...east, start: [179, 0] as const, end: [-179, 0] as const };
  const crossing = legGuidance(dateline, [180, .01])!;
  near(crossing.course, 90); near(crossing.distanceNm, 60.04346, .002);
  assert.ok(crossing.crossTrackNm < 0);
  const reverse = legGuidance({ ...dateline, start: dateline.end, end: dateline.start }, [180, .01])!;
  near(reverse.course, 270); assert.ok(reverse.crossTrackNm > 0);
  const polar = { ...east, start: [-45, 70] as const, end: [45, 70] as const };
  const startCourse = legGuidance(polar, polar.start)!.course;
  const endCourse = legGuidance(polar, polar.end)!.course;
  assert.ok(startCourse < 50 && endCourse > 130, 'course follows the great circle, not constant departure bearing');
});

test('invalid positions, zero-length legs and antipodal endpoints cannot produce guidance', () => {
  assert.equal(legGuidance({ ...east, end: east.start }, [1, 0]), null);
  assert.equal(legGuidance({ ...east, end: [180, 0] }, [1, 0]), null);
  assert.equal(legGuidance(east, [NaN, 0]), null);
  assert.equal(legGuidance(east, [0, 91]), null);
  assert.equal(legGuidance(east, [0, 90]), null, 'equidistant from every point on the equatorial great circle');
});

function snapshot(): AhrsSnapshot {
  const filter = new Ahrs();
  return { phase: 'ready', attitude: filter.update({ time: 0, gyro: [0, 0, 0], specificForce: [0, 0, -G] }),
    crossed: false, warning: '', message: '', calibrationReason: 'ready', progress: 1, gpsLive: true, gpsUsable: true,
    hsiHeading: null, gpsMessage: '', track: 90, speed: 50, altitude: null, altitudeAccuracy: null, gpsTime: 0, position: [1, 0], trueHeading: false };
}
const route = createRouteResolver([])('000000N0000000E 000000N0020000E');
const render = (state: AhrsSnapshot) => renderToStaticMarkup(createElement(Hsi, { state, route }));

function approachPlan(transitionId: string) {
  const data: unknown = JSON.parse(readFileSync(new URL('./fixtures/route-approach-legs.json', import.meta.url), 'utf8'));
  assert.ok(isTerminalProceduresData(data));
  const resolve = createRouteResolver([{ type: 'FeatureCollection',
    meta: { layer: 'airports', revision: '2026-09-03', returned: 1, truncated: false },
    features: [{ type: 'Feature', id: 'KSFO', properties: { ident: 'KSFO' },
      geometry: { type: 'Point', coordinates: [-122.375, 37.619] } }],
  }], undefined, data);
  return resolve({ entries: [{ id: 'origin', text: '370000N1220000W' }, { id: 'entry', text: '372700N1220000W' },
    { id: 'airport', text: 'KSFO', approach: { kind: 'approach', source: 'cifp', airportId: 'KSFO',
      procedureId: 'KSFO:I28R', name: 'ILS OR LOC RWY 28R', cycle: '2609',
      entry: { routeId: 'KSFO:I28R', transitionId, name: transitionId, effectiveDate: '2026-09-03' } } }] });
}

test('a selected IAP contributes its connector and fixed inbound legs to Auto and the manual selector', () => {
  const plan = approachPlan('transition:ARCHI');
  const legs = hsiLegs(plan.legs);
  assert.equal(legs[1]!.to, 'ARCHI', 'the connector shares approach ownership');
  assert.deepEqual(legs.filter(leg => leg.approach).map(leg => leg.to),
    ['ZILED', 'GIRRR', 'DUMBA', 'CEPIN', 'AXMUL', 'RW28R']);
  assert.ok(plan.legs.some(leg => leg.approachPhase === 'missed'));
  const final = plan.legs.find(leg => leg.to.ident === 'RW28R')!.geometry!;
  const position = geographicMidpoint(final[0]!, final[1]!);
  const guidance = nearestLeg(legs, position, 101)!;
  assert.equal(guidance.leg.from, 'AXMUL');
  near(guidance.crossTrackNm, 0);
  near(guidance.course, 298, 1);
  const state = { ...snapshot(), position, track: 101, hsiHeading: { degrees: guidance.course, source: 'gps' as const } };
  const output = renderToStaticMarkup(createElement(Hsi, { state, route: plan }));
  assert.match(output, /Auto · nearest · IAP · AXMUL → RW28R/);
  assert.match(output, /7\. IAP · CEPIN → AXMUL/);
  assert.match(output, /rotate\(0\)" data-testid="hsi-course"/);
  assert.match(output, /GPS track 101° true/);
  assert.doesNotMatch(output, /VIKYU/);
});

test('VTF matches the depicted final extension before the FAF without creating a direct leg or changing distances', () => {
  const plan = approachPlan('vectors');
  const legs = hsiLegs(plan.legs);
  assert.equal(legs.length, 2);
  assert.equal(plan.planningConnections![0]!.to.ident, 'AXMUL');
  const [start, faf] = plan.approachExtensions![0]!;
  const beforeFaf = geographicMidpoint(start!, faf!);
  const selected = nearestLeg(legs, beforeFaf, 298)!;
  assert.equal(selected.leg.approach, 'VTF');
  assert.equal(selected.leg.from, 'AXMUL');
  assert.equal(selected.leg.to, 'RW28R');
  near(selected.segmentDistanceNm, 0);
  near(selected.crossTrackNm, 0);
  near(selected.distanceNm, 15 + plan.legs.find(leg => leg.to.ident === 'RW28R')!.distanceNm, .02);
});

test('HSI follows fixed geometry even if a matched waypoint has slightly different coordinates', () => {
  const [leg] = hsiLegs([{ ...route.legs[0]!, approachPhase: 'approach', geometry: [[0, .0001], [2, .0001]] }]);
  assert.deepEqual(leg!.start, [0, .0001]);
  assert.deepEqual(leg!.end, [2, .0001]);
});

test('missing approach geometry, missed legs and curves cannot become straight-line CDI shortcuts', () => {
  const state = snapshot();
  state.attitude = { ...state.attitude!, yaw: 75, headingStatus: 'tracking', attitudeStd: [3, 3, 5] };
  state.hsiHeading = { degrees: 75, source: 'ahrs' };
  for (const leg of [{ ...route.legs[0]!, approachPhase: 'approach' as const },
    { ...route.legs[0]!, approachPhase: 'missed' as const, geometry: [[0, 0], [2, 0]] as [number, number][] },
    { ...route.legs[0]!, approachPhase: 'approach' as const, geometry: [[0, 0], [1, 1], [2, 0]] as [number, number][] },
    { ...route.legs[0]!, geometry: [[0, 0], [1, 1], [2, 0]] as [number, number][] }]) {
    const output = renderToStaticMarkup(createElement(Hsi, { state, route: { legs: [leg] } }));
    assert.match(output, /No supported route legs/);
    assert.doesNotMatch(output, /data-testid="hsi-(?:course|deviation)"/);
    assert.match(output, /HDG 075° T/, 'unsupported route geometry does not suppress live heading');
  }
});

test('HSI uses the AHRS-owned geographic reference independently of raw GPS track', () => {
  const state = snapshot();
  state.hsiHeading = { degrees: 75, source: 'gps' };
  const output = render(state);
  assert.match(output, /GPS\/IMU · TRUE/);
  assert.match(output, /HDG 075° T/);
  assert.match(output, /Estimated heading 075° true/);
  assert.match(output, /rotate\(-75\)" data-testid="hsi-compass"/);
  assert.match(output, /rotate\(15\)" data-testid="hsi-course"/);
  for (const id of ['heading-estimate', 'heading', 'deviation']) assert.match(output, new RegExp(`data-testid="hsi-${id}"`));
  assert.doesNotMatch(output, /data-testid="hsi-invalid"/);
  state.track = 120;
  assert.match(render(state), /rotate\(-75\)" data-testid="hsi-compass"/, 'raw GPS cannot jump the compass');
  assert.match(render(state), /rotate\(45\)" data-testid="hsi-track"/);
  state.hsiHeading = { degrees: 80, source: 'gps' };
  assert.match(render(state), /rotate\(-80\)" data-testid="hsi-compass"/);
  assert.match(render(state), /rotate\(10\)" data-testid="hsi-course"/);
});

test('uncertainty, heading recovery and motion faults preserve heading and magenta guidance beneath a cross', () => {
  const state = snapshot();
  state.hsiHeading = { degrees: 75, source: 'ahrs' };
  state.attitude = { ...state.attitude!, yaw: 75, headingStatus: 'tracking', attitudeStd: [3, 3, 5] };
  assert.doesNotMatch(render(state), /data-testid="hsi-invalid"/);
  assert.match(render(state), /<title>True heading 075° T<\/title>/);
  for (const change of [{ headingStatus: 'recovering' as const },
    { attitudeStd: [3, 3, 25] as const }, { status: 'degraded' as const },
    { status: 'stale' as const }, { status: 'interrupted' as const }]) {
    const output = render({ ...state, attitude: { ...state.attitude!, ...change } });
    assert.match(output, /HDG 075° T/);
    for (const id of ['invalid', 'course', 'heading', 'deviation']) assert.match(output, new RegExp(`data-testid="hsi-${id}"`));
    assert.match(output, /60\.0 nautical miles to waypoint/);
  }
  state.warning = 'Motion';
  assert.match(render(state), /data-testid="hsi-invalid"/);
});

test('GPS loss preserves an established geographic reference instead of returning to REL', () => {
  const state = snapshot();
  state.hsiHeading = { degrees: 75, source: 'gps' };
  state.gpsLive = false; state.gpsUsable = false; state.position = null; state.track = null;
  assert.match(render(state), /HDG 075° T/);
  assert.match(render(state), /No GPS/);
  assert.match(render(state), /data-testid="hsi-invalid"/);
  assert.doesNotMatch(render(state), /REL |data-testid="hsi-course"/);
});

test('REL is the final fallback and retains all position-based route readings', () => {
  const state = snapshot();
  state.track = null; state.speed = 0; state.gpsUsable = false;
  state.attitude = { ...state.attitude!, yaw: 42 };
  const output = render(state);
  assert.match(output, /REL 042°/);
  assert.match(output, /rotate\(-42\)" data-testid="hsi-compass"/);
  assert.match(output, /data-testid="hsi-relative-heading"/);
  assert.match(output, /data-testid="hsi-invalid"/);
  assert.match(output, /Course 090° true/);
  assert.match(output, /60\.0 nautical miles to waypoint/);
  assert.doesNotMatch(output, /ROUTE GUIDANCE UNAVAILABLE|data-testid="hsi-(?:heading|track|course|deviation)"/);
  state.gpsLive = false; state.position = null;
  assert.match(render(state), /REL 042°/);
  assert.match(render(state), /No GPS/);
  assert.doesNotMatch(render(state), />[NESW]<\/text>/);
});

test('available GPS heading and guidance remain visible during calibration', () => {
  const state = snapshot();
  state.phase = 'calibrating'; state.attitude = null;
  state.hsiHeading = { degrees: 90, source: 'gps' };
  const output = render(state);
  assert.match(output, /Calibration/);
  assert.match(output, /HDG 090° T/);
  assert.match(output, /data-testid="hsi-invalid"/);
  assert.match(output, /data-testid="hsi-course"/);
});

test('invalid low-speed GPS track cannot create a geographic reference or corrupt relative yaw', () => {
  const state = snapshot();
  state.gpsUsable = false; state.speed = 5;
  for (const track of [null, NaN, Infinity]) {
    state.track = track;
    const output = render(state);
    assert.match(output, /REL 000°/);
    assert.match(output, /Low Speed/);
    assert.match(output, /data-testid="hsi-invalid"/);
    assert.doesNotMatch(output, /NaN|Infinity|data-testid="hsi-(?:heading|track|course)"/);
  }
});

test('missing route shows an empty state without hiding heading', () => {
  const state = snapshot();
  state.hsiHeading = { degrees: 75, source: 'gps' };
  const output = renderToStaticMarkup(createElement(Hsi, { state }));
  assert.match(output, /Add a route/);
  assert.match(output, /HDG 075° T/);
  assert.doesNotMatch(output, /data-testid="hsi-invalid"/);
  assert.match(output, /data-testid="hsi-caution">No route/);
});

test('GPS-assisted heading still flags degraded tilt, missing motion and low-speed guidance', () => {
  const state = snapshot();
  state.hsiHeading = { degrees: 75, source: 'gps' };
  for (const change of [
    { warning: 'Motion' as const }, { warning: 'Uncertainty' as const }, { gpsUsable: false, speed: 5 },
    { attitude: { ...state.attitude!, status: 'degraded' as const } },
  ]) {
    const output = render({ ...state, ...change });
    assert.match(output, /data-testid="hsi-invalid"/);
    assert.match(output, /Estimated heading/);
    assert.match(output, /data-testid="hsi-course"/);
  }
});

test('low speed retains heading-referenced course and CDI, including at rest', () => {
  const state = snapshot(), filter = new Ahrs();
  filter.update({ time: 0, gyro: [0, 0, 0], specificForce: [0, 0, -G] });
  filter.alignHeading(75);
  state.attitude = filter.getState(0); state.trueHeading = true;
  state.hsiHeading = { degrees: 75, source: 'ahrs' };
  state.gpsUsable = false;
  for (const speed of [0, .5, 5, 9.99]) {
    state.speed = speed;
    const output = render(state);
    assert.match(output, /data-testid="hsi-caution">Low Speed/);
    assert.doesNotMatch(output, /No GPS|data-testid="hsi-invalid"/);
    assert.match(output, /HDG 075° T/);
    assert.match(output, /rotate\(15\)" data-testid="hsi-course"/);
    assert.match(output, /data-testid="hsi-deviation"/);
    assert.match(output, /60\.0 nautical miles to waypoint/);
  }
});

const model: unknown = JSON.parse(readFileSync(new URL('./fixtures/magnetic-model.json', import.meta.url), 'utf8'));
assert.ok(isMagneticModel(model));

test('simulator magnetic heading stays magnetic and orients true guidance only with usable variation', t => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 8, 18));
  const state: AhrsSnapshot = { ...snapshot(), phase: 'simulator', attitude: null, position: [-122, 37.02], altitude: 3048,
    simulator: { time: 0, heading: { degrees: 62, magnetic: true }, tilt: null, iasKnots: null, tasKnots: null } };
  const californiaRoute = createRouteResolver([])('370000N1230000W 370000N1210000W');
  const magnetic = renderToStaticMarkup(createElement(Hsi, { state, route: californiaRoute, magneticModel: model }));
  assert.match(magnetic, /SIM · MAG/);
  assert.match(magnetic, /HDG 062° M/);
  assert.match(magnetic, /TRUE HDG 075° T/);
  assert.match(magnetic, /TRK 077° M/);
  assert.match(magnetic, /data-testid="hsi-course"/);
  assert.doesNotMatch(magnetic, /Estimated heading|hsi-invalid|Calibration/);
  const noModel = render(state);
  assert.match(noModel, /HDG 062° M/);
  assert.match(noModel, /TRK 090° T/);
  assert.doesNotMatch(noModel, /True heading 062|data-testid="hsi-(?:track|course|invalid)"/);
  const noGps = render({ ...state, position: null, gpsLive: false, gpsUsable: false });
  assert.match(noGps, /HDG 062° M/);
  assert.match(noGps, /No GPS/);
  assert.doesNotMatch(noGps, /hsi-invalid/);
  const noHeading = render({ ...state, simulator: null });
  assert.match(noHeading, /data-testid="hsi-invalid"/);
  assert.doesNotMatch(noHeading, /data-testid="hsi-heading"|Calibration/);
});

test('stationary HSI stays relative even when magnetic variation and a GPS track are available', t => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 8, 18));
  const state = snapshot();
  state.gpsUsable = false; state.speed = 0; state.track = 90;
  state.position = [-122, 37.02]; state.altitude = 3048;
  state.attitude = { ...state.attitude!, yaw: 42 };
  const californiaRoute = createRouteResolver([])('370000N1230000W 370000N1210000W');
  const output = renderToStaticMarkup(createElement(Hsi, { state, route: californiaRoute, magneticModel: model }));
  assert.match(output, /IMU · REL/);
  assert.match(output, /REL 042°/);
  assert.match(output, /rotate\(-42\)" data-testid="hsi-compass"/);
  assert.match(output, /data-testid="hsi-relative-heading"/);
  assert.doesNotMatch(output, /N UP|MAG|TRUE|>[NESW]<|data-testid="hsi-(?:heading|track|course|deviation)"/);
});

test('magnetic rose, heading, track and course share one correction while CDI geometry stays true', t => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 8, 18));
  const state = snapshot(), filter = new Ahrs();
  filter.update({ time: 0, gyro: [0, 0, 0], specificForce: [0, 0, -G] });
  filter.alignHeading(75);
  state.attitude = filter.getState(0); state.trueHeading = true;
  state.hsiHeading = { degrees: 75, source: 'ahrs' };
  const californiaRoute = createRouteResolver([])('370000N1230000W 370000N1210000W');
  state.position = [-122, 37.02]; state.altitude = 3048;
  const trueDisplay = renderToStaticMarkup(createElement(Hsi, { state, route: californiaRoute }));
  const magDisplay = renderToStaticMarkup(createElement(Hsi, { state, route: californiaRoute, magneticModel: model }));
  assert.match(magDisplay, /IMU · MAG/);
  assert.match(magDisplay, /HDG 062° M/); assert.match(magDisplay, /TRK 077° M/);
  assert.match(magDisplay, /Course 077° magnetic/);
  assert.match(magDisplay, /TRUE HDG 075° T/);
  assert.match(magDisplay, /<title>True heading 075° T<\/title>/);
  assert.doesNotMatch(magDisplay, /hsi-true-north|N′/);
  assert.match(magDisplay, /VAR 12\.6° E/);
  for (const id of ['hsi-course', 'hsi-deviation', 'hsi-track', 'hsi-heading']) {
    const transform = new RegExp(`transform="([^"]+)"\\s+data-testid="${id}"`);
    assert.ok(transform.test(magDisplay), id);
    assert.equal(magDisplay.match(transform)![1], trueDisplay.match(transform)![1], id);
  }
  assert.notEqual(magDisplay.match(/rotate\(([^)]+)\)" data-testid="hsi-compass"/)![1],
    trueDisplay.match(/rotate\(([^)]+)\)" data-testid="hsi-compass"/)![1]);
  // Variation also applies to provisional AHRS heading without hiding guidance.
  state.attitude = { ...state.attitude, headingReference: 'relative', headingStatus: 'acquiring' };
  state.hsiHeading = { degrees: 75, source: 'gps' };
  const trackDisplay = renderToStaticMarkup(createElement(Hsi, { state, route: californiaRoute, magneticModel: model }));
  assert.match(trackDisplay, /GPS\/IMU · MAG/);
  assert.match(trackDisplay, /TRK 077° M/);
  assert.match(trackDisplay, /Course 077° magnetic/);
  assert.match(trackDisplay, /rotate\(15\)" data-testid="hsi-track"/);
  assert.match(trackDisplay, /data-testid="hsi-course"/);
  assert.doesNotMatch(trackDisplay, /data-testid="hsi-invalid"/);
  assert.match(trackDisplay, /data-testid="hsi-heading-estimate"/);
  assert.match(trackDisplay, /data-testid="hsi-heading"/);
  assert.match(trackDisplay, /HDG 062° M/);
});

test('expired models and weak polar fields explicitly fall back to TRUE; GPS loss still removes CDI', t => {
  let now = Date.UTC(2030, 0, 1);
  t.mock.method(Date, 'now', () => now);
  const state = snapshot();
  state.attitude = { ...state.attitude!, yaw: 75, headingStatus: 'tracking', attitudeStd: [3, 3, 5] };
  state.hsiHeading = { degrees: 75, source: 'ahrs' };
  const output = () => renderToStaticMarkup(createElement(Hsi, { state, route, magneticModel: model }));
  assert.match(output(), /Magnetic model expired · using TRUE/);
  assert.match(output(), /HDG 075° T/);
  assert.match(output(), /TRK 090° T/); assert.doesNotMatch(output(), /IMU · MAG/);
  now = Date.UTC(2026, 8, 18);
  for (const position of [[140, 86], [0, 85]] as const) {
    state.position = position;
    assert.match(output(), /Magnetic reference weak · using TRUE/);
    assert.doesNotMatch(output(), /IMU · MAG/);
  }
  state.position = [-122, 37]; state.gpsLive = false; state.gpsUsable = false;
  assert.match(output(), /No GPS/); assert.doesNotMatch(output(), /data-testid="hsi-course"/);
});
