import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateFlightProfile, calculateWindFlight, createRouteResolver, DEFAULT_ROUTE_PROFILE,
  profileLegConsumption, profilePointKey, routeDraftFromText, type FlightWindPoint, type WindVector, type RoutePlan } from '../src/index.js';
import { reachedAltitude, verticalDistance } from './flight-reference.js';

const resolve = createRouteResolver([]);
const aircraft = { id: 'test', name: 'Test', cruiseTasKt: 120, cruiseFuelGph: 8,
  climb: { cruise: { iasKt: 80, rateFpm: 500, fuelGph: 12 } }, descent: { iasKt: 100, rateFpm: 500, fuelGph: 6 } };
function route(text = '000000N0000000E 000000N0001000E 000000N0010000E 000000N0020000E', level = false) {
  const draft = routeDraftFromText(text), plan = resolve(draft);
  return resolve({ ...draft, profile: { ...DEFAULT_ROUTE_PROFILE, cruiseAltitudeFt: 11500, aircraft,
    crossings: level ? [] : [plan.waypoints[0]!, plan.waypoints.at(-1)!].map(p => ({ point: profilePointKey(p), relation: 'at', altitudeFt: 0 })) } });
}
const solve = (plan: RoutePlan, wind: WindVector | null) => calculateWindFlight(plan, 0, async points => points.map(() => wind), new AbortController().signal);
const near = (actual: number, expected: number, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

test('calm reproduces the shared profile and phase fuel; missing winds remain distinguishable', async () => {
  const plan = route(), still = calculateFlightProfile(plan), calm = await solve(plan, { eastKt: 0, northKt: 0 }), missing = await solve(plan, null);
  assert.equal(still.legs.length, 3);
  assert.equal(calm.legs.length, 3); assert.equal(missing.legs.length, 3);
  for (const result of [calm, missing]) {
    assert.equal(result.profile.points.length, 4);
    result.profile.points.forEach((point, i) => near(point.altitudeFt!, still.points[i]!.altitudeFt!));
    const toc = result.profile.legs.flatMap(leg => leg.path).find(point => point.altitudeFt === 11500)!;
    near(toc.distanceNm, verticalDistance(0, 11500, 80, 500), .000001);
  }
  for (let i = 0; i < still.legs.length; i++) {
    const expected = profileLegConsumption(still.legs[i]!, plan.profile!);
    near(calm.legs[i]!.minutes!, expected.minutes!); near(calm.legs[i]!.gallons!, expected.gallons!);
    near(missing.legs[i]!.minutes!, expected.minutes!); near(missing.legs[i]!.gallons!, expected.gallons!);
    near(calm.legs[i]!.windCoverage, 1); assert.equal(missing.legs[i]!.windCoverage, 0);
  }
});

test('head, tail and crosswinds retain altitude-dependent climb reach, 500 ft/min and phase fuel', async () => {
  const plan = route(), head = await solve(plan, { eastKt: -20, northKt: 0 }), tail = await solve(plan, { eastKt: 20, northKt: 0 });
  const crosswind = await solve(plan, { eastKt: 10, northKt: 35 });
  assert.ok(head.profile.points[1]!.altitudeFt! > tail.profile.points[1]!.altitudeFt!);
  for (const [result, wind, cross] of [[head, -20, 0], [tail, 20, 0], [crosswind, 10, 35]] as const) {
    const toc = result.profile.legs.flatMap(leg => leg.path).find(point => point.altitudeFt === 11500)!;
    near(toc.distanceNm, verticalDistance(0, 11500, 80, 500, () => ({ tail: wind, cross })), .005);
    let totalClimb = 0, totalDescent = 0, expectedFuel = 0;
    for (let i = 0; i < result.profile.legs.length; i++) {
      const leg = result.profile.legs[i]!;
      let duration = 0;
      for (let j = 1; j < leg.path.length; j++) {
        const a = leg.path[j - 1]!, b = leg.path[j]!, change = b.altitudeFt - a.altitudeFt;
        const vertical = Math.abs(change) > 1e-7;
        const minutes = vertical ? Math.abs(change) / 500 : (b.distanceNm - a.distanceNm) * 60 / (Math.sqrt(120 ** 2 - cross ** 2) + wind);
        if (vertical) near(b.distanceNm - a.distanceNm,
          verticalDistance(a.altitudeFt, b.altitudeFt, change > 0 ? 80 : 100, 500, () => ({ tail: wind, cross })), .0005);
        if (change > 1e-7) totalClimb += minutes; else if (change < -1e-7) totalDescent += minutes;
        expectedFuel += minutes * (change > 1e-7 ? 12 : change < -1e-7 ? 6 : 8) / 60;
        duration += minutes;
      }
      near(result.legs[i]!.minutes!, duration);
    }
    near(totalClimb, 23); near(totalDescent, 23);
    near(result.legs.reduce((sum, leg) => sum + leg.gallons!, 0), expectedFuel);
  }
});

test('winds changing within one leg integrate harmonic GS, time-weighted heading, fuel and station ETA', async () => {
  const plan = route('000000N0000000E 000000N0020000E', true), queries: (readonly FlightWindPoint[])[] = [];
  const result = await calculateWindFlight(plan, 1000, async points => {
    queries.push(points);
    return points.map(p => p.coordinate[0] < 1 ? { eastKt: 20, northKt: 15 } : { eastKt: -20, northKt: -30 });
  }, new AbortController().signal);
  // Each wind occupies half the distance, not half the flight time.
  const length = plan.legs[0]!.distanceNm;
  const first = length / 2 / (Math.sqrt(120 ** 2 - 15 ** 2) + 20) * 60;
  const second = length / 2 / (Math.sqrt(120 ** 2 - 30 ** 2) - 20) * 60;
  const firstHeading = Math.PI / 2 + Math.asin(15 / 120), secondHeading = Math.PI / 2 - Math.asin(30 / 120);
  const heading = Math.atan2(first * Math.sin(firstHeading) + second * Math.sin(secondHeading),
    first * Math.cos(firstHeading) + second * Math.cos(secondHeading)) * 180 / Math.PI;
  assert.equal(result.legs.length, 1);
  const leg = result.legs[0]!;
  near(leg.minutes!, first + second); near(leg.gallons!, (first + second) * 8 / 60);
  near(leg.groundspeedKt!, length / (first + second) * 60);
  near(leg.headingTrue!, heading); near(leg.tailwindKt!, 20 * (first - second) / (first + second));
  assert.equal(leg.windCoverage, 1); assert.equal(leg.blocked, false);
  assert.ok(queries.length >= 2 && queries.length <= 12);
  assert.ok(queries.at(-1)!.length > 2);
  for (const point of queries.at(-1)!) {
    const lon = point.coordinate[0], minutes = Math.min(lon, 1) * first + Math.max(0, lon - 1) * second;
    near(point.time, 1000 + minutes * 60_000, .001);
    assert.equal(point.altitudeFt, 11500);
  }
});

test('altitude shear converges to the independently integrated climb reach', async () => {
  const plan = route();
  const shear = await calculateWindFlight(plan, 0, async points => points.map(p => ({ eastKt: p.altitudeFt / 500, northKt: 0 })), new AbortController().signal);
  const distance = plan.legs[0]!.distanceNm;
  const altitude = reachedAltitude(distance, 0, 11500, 80, 500, height => ({ tail: height / 500, cross: 0 }));
  near(shear.profile.points[1]!.altitudeFt!, altitude, 3);
  near(shear.legs[0]!.minutes!, altitude / 500, .01);
  assert.deepEqual(shear.profile.issues, []);
  assert.equal(shear.legs.length, 3);
  assert.ok(shear.legs.every(leg => leg.minutes! > 0 && leg.windCoverage === 1 && !leg.blocked));
});

test('an estimated connection supplies planning ETA and winds for downstream measured legs', async () => {
  const plan = route('000000N0000000E UNKNOWN 000000N0010000E 000000N0020000E', true);
  const queries: (readonly FlightWindPoint[])[] = [];
  const result = await calculateWindFlight(plan, 1000, async points => {
    queries.push(points);
    return points.map(() => ({ eastKt: 20, northKt: 0 }));
  }, new AbortController().signal);
  assert.deepEqual(result.profile.legs.map(leg => leg.estimated), [true, false]);
  assert.equal(plan.legs.length, 1, 'the estimated connection does not become a measured table leg');
  assert.deepEqual(result.legs.map(leg => leg.windCoverage), [1, 1]);
  const length = result.profile.legs.at(-1)!.endNm;
  for (const leg of result.legs) near(leg.groundspeedKt!, 140);
  const final = queries.at(-1)!;
  assert.ok(final.length > 2);
  assert.ok(final.at(-1)!.coordinate[0] > 1.9, 'forecast queries continue beyond the estimated connection');
  for (const point of final) near(point.time, 1000 + length * point.coordinate[0] / 2 / 140 * 3600_000, .001);
});

test('an unflyable leg withholds heading, GS, time and fuel', async () => {
  const blocked = await solve(route('000000N0000000E 000000N0010000E', true), { eastKt: -150, northKt: 0 });
  assert.equal(blocked.legs.length, 1);
  assert.deepEqual(blocked.legs[0], { blocked: true, minutes: null, gallons: null, groundspeedKt: null,
    headingTrue: null, tailwindKt: null, windCoverage: 0 });
});

test('cancellation prevents another forecast request', async () => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(calculateWindFlight(route(), 0, async () => assert.fail('cancelled'), controller.signal), { name: 'AbortError' });
});

test('cancellation during a query rejects even a converged late response', async () => {
  const controller = new AbortController();
  await assert.rejects(calculateWindFlight(route(), 0, async points => {
    controller.abort();
    return points.map(() => ({ eastKt: 0, northKt: 0 }));
  }, controller.signal), { name: 'AbortError' });
});

test('wind-induced crossing conflicts stay explicit instead of oscillating back to a calm feasible path', async () => {
  const plan = route('000000N0000000E 000000N0000500E 000000N0010000E');
  plan.profile = { ...plan.profile!, crossings: [...plan.profile!.crossings,
    { point: profilePointKey(plan.waypoints[1]!), relation: 'at', altitudeFt: 1500 }] };
  assert.ok(calculateFlightProfile(plan).legs[0]!.path.length > 0);
  const result = await solve(plan, { eastKt: 30, northKt: 0 });
  assert.equal(result.profile.legs[0]!.path.length, 0);
  assert.equal(result.legs[0]!.minutes, null);
  assert.match(result.profile.legs[0]!.issue!, /constraints exceed/);
  assert.ok(result.profile.legs[1]!.path.length > 0, 'a separately feasible section retains automatic planning');
});

test('forecast wind can resolve a still-air climb or descent conflict without publishing the sampling seed', async () => {
  for (const [start, end, ias] of [[0, 2000, 80], [2000, 0, 100]] as const) {
    const plan = route('000000N0000000E 000000N0000500E 000000N0010000E');
    plan.profile = { ...plan.profile!, crossings: plan.waypoints.map((point, i) => ({
      point: profilePointKey(point), relation: 'at', altitudeFt: i === 0 ? start : end,
    })) };
    const initial = calculateFlightProfile(plan), before = structuredClone(initial);
    const distance = plan.legs[0]!.distanceNm;
    assert.ok(verticalDistance(start, end, ias, 500) > distance);
    assert.ok(verticalDistance(start, end, ias, 500, () => ({ tail: -30, cross: 0 })) < distance);
    assert.equal(initial.legs[0]!.path.length, 0);
    for (const wind of [null, { eastKt: 0, northKt: 0 }, { eastKt: -30, northKt: 0 }]) {
      let calls = 0;
      const result = await calculateWindFlight(plan, 0, async points => {
        calls++;
        assert.ok(points.some(point => point.coordinate[0] < 5 / 60));
        assert.ok(points.every(point => Number.isFinite(point.altitudeFt) && Number.isFinite(point.time)));
        return points.map(() => wind);
      }, new AbortController().signal, initial);
      assert.ok(calls > 0 && calls <= 12);
      const leg = result.profile.legs[0]!;
      if (wind?.eastKt === -30) {
        assert.ok(leg.path.length > 0);
        assert.equal(leg.path[0]!.altitudeFt, start);
        assert.equal(leg.path.at(-1)!.altitudeFt, end);
        assert.doesNotMatch(leg.issue ?? '', /constraints exceed/);
        for (let j = 1; j < leg.path.length; j++) {
          const a = leg.path[j - 1]!, b = leg.path[j]!;
          if (Math.abs(b.altitudeFt - a.altitudeFt) > 1e-7) near(b.distanceNm - a.distanceNm,
            verticalDistance(a.altitudeFt, b.altitudeFt, b.altitudeFt > a.altitudeFt ? 80 : 100, 500, () => ({ tail: -30, cross: 0 })), .0005);
        }
        assert.ok(result.legs[0]!.minutes! >= 4);
        assert.equal(result.legs[0]!.windCoverage, 1);
      } else {
        assert.equal(leg.path.length, 0);
        assert.equal(result.legs[0]!.minutes, null);
        assert.match(leg.issue!, /constraints exceed/);
      }
    }
    assert.deepEqual(initial, before, 'the published baseline remains untouched');
  }
});

test('a sampling estimate cannot invent an unknown airport departure altitude or downstream ETA', async () => {
  const plan = route();
  plan.waypoints[0]!.layer = 'airports';
  plan.profile = { ...plan.profile!, crossings: plan.profile!.crossings.slice(1) };
  const result = await calculateWindFlight(plan, 0, async () => assert.fail('departure height and ETA are unknown'), new AbortController().signal);
  assert.equal(result.profile.points[0]!.altitudeFt, undefined);
  assert.equal(result.profile.legs[0]!.path.length, 0);
  assert.equal(result.legs[0]!.minutes, null);
  assert.match(result.profile.legs[0]!.issue!, /Set a crossing altitude/);
});
