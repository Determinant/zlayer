import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateFlightProfile, calculateWindFlight, createRouteResolver, DEFAULT_ROUTE_PROFILE, planningTas,
  profileAltitudeAt, profileLegConsumption, profilePointKey, routeDraftFromText, stillAirLegs,
  type FlightWindPoint, type WindVector, type RoutePlan } from '../src/index.js';
import { reachedAltitude, verticalDistance } from './flight-reference.js';

const resolve = createRouteResolver([]);
const aircraft = { id: 'test', name: 'Test', cruiseTasKt: 120, cruiseFuelGph: 8,
  climb: { cruise: { iasKt: 80, rateFpm: 500, fuelGph: 12 } }, descent: { iasKt: 100, rateFpm: 500, fuelGph: 6 } };
function route(text = '000000N0000000E 000000N0001000E 000000N0010000E 000000N0020000E', level = false) {
  const draft = routeDraftFromText(text), plan = resolve(draft);
  return resolve({ ...draft, profile: { ...DEFAULT_ROUTE_PROFILE, cruiseAltitudeFt: 11500, aircraft,
    crossings: level ? [] : [plan.waypoints[0]!, plan.waypoints.at(-1)!].map(p => ({ point: profilePointKey(p), relation: 'at', altitudeFt: 0 })) } });
}
function solve(plan: RoutePlan, wind: WindVector | null | ((point: FlightWindPoint) => WindVector | null)) {
  const sample = typeof wind === 'function' ? wind : () => wind;
  return calculateWindFlight(plan, 0, async points => points.map(sample), new AbortController().signal);
}
const near = (actual: number, expected: number, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

for (const speed of ['KTAS', 'KIAS']) test(`forecast edges split a ${speed} climb, cruise or descent in strong tailwinds`, async () => {
  const plan = route('000000N0000000E 000000N0020000E');
  plan.profile = { ...plan.profile!, cruiseAltitudeFt: 6000, aircraft: speed === 'KIAS' ? aircraft : { ...aircraft,
    climb: { cruise: { tasKt: 80, rateFpm: 500, fuelGph: 12 } }, descent: { tasKt: 100, rateFpm: 500, fuelGph: 6 } } };
  const verticalNm = speed === 'KTAS' ? 36 : verticalDistance(0, 6000, 80, 500) + verticalDistance(6000, 0, 100, 500);
  for (const [start, end] of [[0, 52], [0, 570], [0, 1217], [0, 2494], [200, 205], [700, 2300], [0, 0]] as const) {
    const validTime = { from: start * 1000, until: end * 1000 };
    const result = await calculateWindFlight(plan, 0, async points => ({ validTime, samples: points.map(p =>
      p.time >= validTime.from && p.time <= validTime.until ? { eastKt: 70, northKt: 0 } : null) }), new AbortController().signal);
    const leg = result.legs[0]!;
    // Two 12-minute vertical phases leave the remaining distance for cruise.
    // The tailwind contribution stops at the earlier of forecast end or landing.
    const still = 1440 + (plan.distanceNm - verticalNm) * 30;
    const covered = Math.min(end - start, (still - start) * 120 / 190);
    const seconds = still - covered * 70 / 120;
    near(leg.minutes! * 60, seconds, .01);
    near(leg.minutes! * 60 * leg.windCoverage, covered, .01);
    near(leg.gallons!, 3.6 + (seconds - 1440) * 8 / 3600, .0001);
  }
});

test('KIAS cruise follows the solved level while KTAS climb and descent keep constant airspeeds with and without wind', async () => {
  const plan = route('000000N0000000E 000000N0010000E 000000N0020000E 000000N0030000E');
  const intent = plan.profile = { ...plan.profile!, cruiseAltitudeFt: 10000, aircraft: {
    id: 'mixed', name: 'Mixed', cruiseIasKt: 120, cruiseFuelGph: 8,
    climb: { cruise: { tasKt: 80, rateFpm: 500, fuelGph: 12 } }, descent: { tasKt: 100, rateFpm: 500, fuelGph: 6 },
  } };
  const baseline = calculateFlightProfile(plan);
  for (const tail of [0, -15, 20]) {
    const cross = tail ? 30 : 0;
    const gs = (tas: number) => Math.sqrt(tas ** 2 - cross ** 2) + tail;
    const result = tail ? await solve(plan, { eastKt: tail, northKt: cross })
      : { profile: baseline, legs: stillAirLegs(baseline, intent) };
    const first = result.profile.legs[0]!, last = result.profile.legs[2]!;
    const up = gs(80) / 3, down = gs(100) / 3;
    near(first.path.at(-2)!.distanceNm, up);
    near(last.endNm - last.path[1]!.distanceNm, down);
    near(profileAltitudeAt(first.path, up * .4567)!, 4567);
    near(profileAltitudeAt(last.path, last.endNm - down * .7654)!, 7654);
    const level = gs(planningTas(120, 10000));
    near(result.legs[1]!.groundspeedKt!, level);
    const hours = (last.endNm - up - down) / level;
    near(result.legs.reduce((sum, leg) => sum + leg.minutes!, 0), 40 + 60 * hours);
    near(result.legs.reduce((sum, leg) => sum + leg.gallons!, 0), 6 + 8 * hours);
    if (!tail) near(profileLegConsumption(first, intent).minutes!, result.legs[0]!.minutes!);
  }
  // A hard ceiling can put cruise below the default target.
  const middle = baseline.legs[1]!;
  plan.profile = { ...intent, legs: [{ from: profilePointKey(middle.from), to: profilePointKey(middle.to), maximumAltitudeFt: 5000 }] };
  near((await solve(plan, null)).legs[1]!.groundspeedKt!, planningTas(120, 5000));
});

test('mixed KTAS and KIAS slopes meet at the reachable peak or valley, including a custom climb', async () => {
  for (const peak of [true, false]) for (const custom of [true, false]) {
    const plan = route('000000N0000000E 000000N0002000E');
    const startFt = peak ? 1000 : 11000;
    const [from, to] = plan.waypoints.map(profilePointKey);
    plan.profile = { ...plan.profile!, cruiseAltitudeFt: peak ? 11000 : 1000,
      crossings: plan.profile!.crossings.map(c => ({ ...c, altitudeFt: startFt })),
      aircraft: custom ? aircraft : { ...aircraft, descent: { tasKt: 100, rateFpm: 500 } },
      legs: custom ? [{ from: from!, to: to!, climb: { mode: 'custom', performance: { tasKt: 80, rateFpm: 500 } } }] : [] };
    for (const tail of [0, 10]) {
      const profile = tail ? (await solve(plan, { eastKt: tail, northKt: 0 })).profile : calculateFlightProfile(plan);
      const leg = profile.legs[0]!, turn = leg.path.reduce((a, b) => (a.altitudeFt > b.altitudeFt) === peak ? a : b);
      const distance = (tas: boolean, speed: number) => tas ? Math.abs(startFt - turn.altitudeFt) / 500 / 60 * (speed + tail)
        : verticalDistance(startFt, turn.altitudeFt, speed, 500, () => ({ tail, cross: 0 }));
      const climb = distance(custom, 80), descent = distance(!custom, 100);
      near(turn.distanceNm, peak ? climb : descent, tail ? .005 : 1e-6);
      near(leg.endNm - turn.distanceNm, peak ? descent : climb, tail ? .005 : 1e-6);
    }
  }
});

test('a wind retry samples a constant-TAS climb in feet and recovers an unreachable crossing', async () => {
  const plan = route('000000N0000000E 000000N0000500E');
  plan.profile = { ...plan.profile!, aircraft: { ...aircraft, climb: { cruise: { tasKt: 90, rateFpm: 500 } } },
    crossings: plan.profile!.crossings.map((crossing, index) => ({ ...crossing, altitudeFt: index * 2000 })) };
  const baseline = calculateFlightProfile(plan).legs[0]!;
  assert.equal(baseline.path.length, 0);
  near(baseline.performanceGap!.reachableFt, baseline.endNm * 500 * 60 / 90);
  let first = true;
  const result = await calculateWindFlight(plan, 0, async points => {
    if (first) for (const point of points) near(point.altitudeFt, point.coordinate[0] * 12 * 2000);
    first = false;
    return points.map(() => ({ eastKt: -20, northKt: 0 }));
  }, new AbortController().signal);
  assert.equal(result.profile.points[1]!.altitudeFt, 2000);
  assert.equal(result.legs[0]!.windCoverage, 1);
});

test('calm reproduces the shared profile and phase fuel; missing winds remain distinguishable', async () => {
  const plan = route(), still = calculateFlightProfile(plan);
  assert.equal(still.legs.length, 3);
  for (const wind of [{ eastKt: 0, northKt: 0 }, null]) {
    const { profile, legs } = await solve(plan, wind);
    assert.equal(legs.length, 3);
    assert.equal(profile.points.length, 4);
    profile.points.forEach((point, i) => near(point.altitudeFt!, still.points[i]!.altitudeFt!));
    const toc = profile.legs.flatMap(leg => leg.path).find(point => point.altitudeFt === 11500)!;
    near(toc.distanceNm, verticalDistance(0, 11500, 80, 500));
    legs.forEach((leg, i) => {
      const expected = profileLegConsumption(still.legs[i]!, plan.profile!);
      near(leg.minutes!, expected.minutes!); near(leg.gallons!, expected.gallons!);
      near(leg.windCoverage, wind ? 1 : 0);
    });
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
  for (const point of [plan.waypoints[0]!, plan.waypoints.at(-1)!]) {
    point.layer = 'airports';
    point.feature.properties.elevationFt = 0;
  }
  const shear = await solve(plan, p => ({ eastKt: p.altitudeFt / 500, northKt: 0 }));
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

const blockedLeg = { blocked: true, minutes: null, gallons: null, groundspeedKt: null,
  headingTrue: null, tailwindKt: null, windCoverage: 0 };

test('an unflyable leg withholds heading, GS, time and fuel', async () => {
  const blocked = await solve(route('000000N0000000E 000000N0010000E', true), { eastKt: -150, northKt: 0 });
  assert.deepEqual(blocked.legs, [blockedLeg]);
});

test('wind cannot replace the departure climb or final descent with cruise at field elevation', async () => {
  const plan = route('400000N1050000W 410000N1050000W', true);
  for (const point of plan.waypoints) {
    point.layer = 'airports';
    point.feature.properties.elevationFt = 100;
  }
  plan.profile = { ...plan.profile!, cruiseAltitudeFt: 5500, aircraft: { ...aircraft,
    climb: { cruise: { ...aircraft.climb.cruise, iasKt: 55 } } } };
  const fly = (wind: (lat: number) => WindVector | null) => solve(plan, p => wind(p.coordinate[1]));
  for (const [flight, issue] of [
    [await fly(lat => lat < 40.08 ? { eastKt: 0, northKt: -60 } : null), /departure climb/],
    [await fly(lat => lat > 40.92 ? { eastKt: 0, northKt: -105 } : null), /final descent/],
    [await fly(lat => lat < 40.08 ? { eastKt: 65, northKt: 0 } : null), /departure climb/],
  ] as const) {
    assert.deepEqual(flight.legs, [blockedLeg]);
    assert.deepEqual(flight.profile.legs[0]!.path, []);
    assert.match(flight.profile.issues[0]!, issue);
    assert.ok(flight.profile.points.every(point => point.anchorOnly));
  }
  const cruise = await fly(lat => lat > 40.4 && lat < 40.6 ? { eastKt: 0, northKt: -110 } : null);
  assert.equal(cruise.legs[0]!.blocked, false, 'cruise can remain flyable when neither vertical phase is possible');
  assert.ok(cruise.legs[0]!.minutes! > 0);
  assert.deepEqual(cruise.profile.issues, []);
});

test('a blocked departure stops the forecast clock while an independent crossing can resume in still air', async () => {
  const plan = route('000000N0000000E 000000N0010000E 000000N0020000E', true);
  plan.waypoints[0]!.layer = 'airports';
  plan.waypoints[0]!.feature.properties.elevationFt = 100;
  plan.profile = { ...plan.profile!, crossings: [{ point: profilePointKey(plan.waypoints[1]!), relation: 'at', altitudeFt: 11500 }] };
  const result = await solve(plan, p => ({ eastKt: p.coordinate[0] < .08 ? -90 : 20, northKt: 0 }));
  assert.equal(result.legs[0]!.blocked, true);
  assert.equal(result.legs[1]!.windCoverage, 0);
  near(result.legs[1]!.groundspeedKt!, aircraft.cruiseTasKt);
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

for (const via of ['', '000000N0000230E ']) test(`wind conflicts span the whole climb ${via ? 'across an automatic fix' : 'on a direct leg'}`, async () => {
  const plan = route(`000000N0000000E ${via}000000N0000500E 000000N0010000E`);
  plan.profile = { ...plan.profile!, crossings: [...plan.profile!.crossings,
    { point: profilePointKey(plan.waypoints.at(-2)!), relation: 'at', altitudeFt: 1500 }] };
  const calm = calculateFlightProfile(plan);
  assert.ok(calm.legs.every(leg => leg.path.length));
  const { profile, legs } = await solve(plan, { eastKt: 30, northKt: 0 });
  assert.equal(legs.length, via ? 3 : 2);
  for (const [i, leg] of profile.legs.slice(0, -1).entries()) {
    assert.deepEqual(leg.path, []);
    assert.match(leg.issue!, /constraints exceed/);
    assert.equal(legs[i]!.minutes, null);
  }
  const last = legs.at(-1)!, independent = calm.legs.at(-1)!;
  assert.deepEqual(profile.legs.at(-1)!.path, independent.path);
  assert.equal(last.windCoverage, 0);
  assert.equal(last.tailwindKt, null);
  near(last.minutes!, profileLegConsumption(independent, plan.profile!).minutes!);
});

test('a late still-air ETA must not block a flyable track, with or without a midpoint', async () => {
  // Integrating 60 + sqrt(100² − (70 + 21t)²) kt over 150.101 NM takes
  // 80.765 min. The crosswind reaches TAS at 85.71 min, before the still-air ETA.
  for (const via of ['', '361500N1000000W ']) {
    const plan = route(`350000N1000000W ${via}373000N1000000W`, true);
    plan.profile = { ...plan.profile!, cruiseAltitudeFt: 16500, aircraft: { ...aircraft, cruiseTasKt: 100 } };
    const flight = await solve(plan, p => ({ eastKt: 70 + 21 * p.time / 3600_000, northKt: 60 }));
    assert.ok(flight.legs.every(leg => !leg.blocked && leg.windCoverage === 1));
    near(flight.legs.reduce((sum, leg) => sum + leg.minutes!, 0), 80.765, .01);
  }
});

test('a downstream failure still converges the time-dependent winds, fuel and GS before it', async () => {
  const prefix = '000000N0000000E 000000N0020000E';
  const fly = (plan: RoutePlan) => solve(plan, p =>
    p.coordinate[0] > 2 ? { eastKt: 0, northKt: 150 } : { eastKt: 10 + .5 * p.time / 60_000, northKt: 0 });
  const expected = await fly(route(prefix, true));
  for (const suffix of [' 000000N0030000E', ' 000000N0030000E 000000N0040000E']) {
    const result = await fly(route(prefix + suffix, true));
    assert.deepEqual(result.legs[0], expected.legs[0]);
    assert.equal(result.legs[1]!.blocked, true);
    if (result.legs[2]) assert.equal(result.legs[2].windCoverage, 0);
  }
});

test('a blocked track cannot supply a forecast ETA to the following leg', async () => {
  const plan = route('000000N0000000E 000000N0010000E 010000N0010000E', true);
  const result = await solve(plan, { eastKt: -125, northKt: 0 });
  assert.ok(result.legs[0]!.blocked);
  assert.equal(result.legs[1]!.blocked, false);
  assert.equal(result.legs[1]!.windCoverage, 0);
  near(result.legs[1]!.groundspeedKt!, aircraft.cruiseTasKt);
});

test('static conflicts never get an estimated wind path, even between exact crossings', async () => {
  const plan = route();
  plan.profile = { ...plan.profile!, legs: [{
    from: profilePointKey(plan.waypoints[0]!), to: profilePointKey(plan.waypoints[1]!), minimumAltitudeFt: 3000 }] };
  const result = await calculateWindFlight(plan, 0, async () => assert.fail('no forecast ETA'), new AbortController().signal);
  assert.equal(result.profile.legs[0]!.path.length, 0);
  assert.match(result.profile.legs[0]!.issue!, /leg minimum/);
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
        assert.equal(result.legs[1]!.windCoverage, 0, 'sampling estimates cannot supply a forecast ETA');
      }
    }
    assert.deepEqual(initial, before, 'the published baseline remains untouched');
  }
});

test('wind-adjusted timing spans automatic fixes without moving the climb preset or adding a level change', async () => {
  const plan = route('000000N0000000E 000000N0001000E 000000N0010000E 000000N0020000E', true);
  const [a, b, c] = plan.waypoints.map(profilePointKey) as [string, string, string];
  for (const timing of ['start', 'finish'] as const) {
    plan.profile = { ...plan.profile!, crossings: [
      { point: a, relation: 'level', altitudeFt: 2500 }, { point: c, relation: 'level', altitudeFt: 8500, timing }],
      legs: [{ from: b, to: c, climb: { mode: 'custom', performance: { iasKt: 95, rateFpm: 450 } } }] };
    const flight = await solve(plan, { eastKt: 20, northKt: 0 });
    const altitude = reachedAltitude(plan.legs[0]!.distanceNm, 2500, 8500, 80, 500, () => ({ tail: 20, cross: 0 }));
    near(flight.profile.points[1]!.altitudeFt!, timing === 'start' ? altitude : 2500, 1);
    assert.deepEqual(flight.profile.points.slice(2).map(p => p.altitudeFt), [8500, 8500]);
    assert.deepEqual(flight.profile.legs.map(leg => leg.climb.mode), ['cruise', 'custom', 'cruise']);
    assert.ok(flight.legs.every(l => l.windCoverage === 1 && l.minutes! > 0));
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

test('a known crossing restarts altitude planning after an unknown departure without inventing an ETA', async () => {
  const plan = route();
  plan.waypoints[0]!.layer = 'airports';
  plan.profile = { ...plan.profile!, crossings: [
    { point: profilePointKey(plan.waypoints[2]!), relation: 'at', altitudeFt: 3000 }, plan.profile!.crossings[1]!] };
  const flight = await calculateWindFlight(plan, 0, async () => assert.fail('time to the restart is unknown'), new AbortController().signal);
  assert.deepEqual(flight.profile.legs.map(leg => !!leg.path.length), [false, false, true]);
  assert.deepEqual(flight.profile.points.map(p => p.altitudeFt), [undefined, undefined, 3000, 0]);
  assert.equal(flight.legs[2]!.windCoverage, 0);
  assert.ok(flight.legs[2]!.minutes! > 0);
});

test('relaxing a final crossing retains wind-assisted feasibility for climbs and descents', async () => {
  for (const [start, end, relation] of [[0, 2000, 'above'], [2000, 0, 'below']] as const) {
    const plan = route('000000N0000000E 000000N0000500E');
    plan.profile = { ...plan.profile!, cruiseAltitudeFt: end, crossings: [
      { point: profilePointKey(plan.waypoints[0]!), altitudeFt: start, relation: 'at' },
      { point: profilePointKey(plan.waypoints[1]!), altitudeFt: end, relation }] };
    assert.equal(calculateFlightProfile(plan).legs[0]!.path.length, 0);
    const result = await solve(plan, { eastKt: -30, northKt: 0 });
    assert.equal(result.profile.points.at(-1)!.altitudeFt, end);
    assert.equal(result.legs[0]!.windCoverage, 1);
    assert.ok(result.legs[0]!.minutes! > 0);
  }
});

test('a descent into a window samples the limiting upper edge without descending below it', async () => {
  const plan = route('000000N0000000E 000000N0000500E');
  plan.profile = { ...plan.profile!, cruiseAltitudeFt: 0, crossings: [
    { point: profilePointKey(plan.waypoints[0]!), altitudeFt: 2000, relation: 'at' },
    { point: profilePointKey(plan.waypoints[1]!), altitudeFt: -1000, maximumAltitudeFt: 0, relation: 'between' }] };
  assert.equal(calculateFlightProfile(plan).legs[0]!.path.length, 0);
  const result = await solve(plan, p => {
    assert.ok(p.altitudeFt >= 0 && p.altitudeFt <= 2000);
    return { eastKt: -30, northKt: 0 };
  });
  assert.equal(result.profile.points.at(-1)!.altitudeFt, 0);
  assert.equal(result.legs[0]!.windCoverage, 1);
});

test('permissive departure and arrival limits preserve the wind solution and field anchors', async () => {
  const plan = route('000000N0000000E 000000N0010000E', true);
  for (const point of plan.waypoints) {
    point.layer = 'airports';
    point.feature.properties.elevationFt = 100;
  }
  const wind = { eastKt: -20, northKt: 10 };
  const original = await solve(plan, wind);
  plan.profile = { ...plan.profile!, crossings: plan.waypoints.map(p => ({
    point: profilePointKey(p), relation: 'below', altitudeFt: 15000,
  })) };
  assert.deepEqual(await solve(plan, wind), original);
});
