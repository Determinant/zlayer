import assert from 'node:assert/strict';
import test from 'node:test';
import type { FeatureCollectionResponse } from '@zlayer/contracts';
import { calculateFlightProfile, DEFAULT_ROUTE_PROFILE, isRouteProfileIntent, migrateRouteProfileClimb, planningTas, profileAltitudeAt, profileAltitudeRange, profileLegConsumption, profilePointKey,
  createRouteResolver, routeDraftFromText, type AircraftPerformance, type RouteProfileIntent, type RouteApproach, type RouteDeparture, type RouteArrival } from '../src/index.js';
import { reachedAltitude, verticalDistance } from './flight-reference.js';

export const aircraft = { id: 'test', name: 'Test aircraft', cruiseTasKt: 120,
  climb: { cruise: { iasKt: 80, rateFpm: 600 }, vy: { iasKt: 70, rateFpm: 700 } }, descent: { iasKt: 100, rateFpm: 500 } } satisfies AircraftPerformance;
const resolve = createRouteResolver([]);
function route(text = '000000N0000000E 000000N0010000E 000000N0020000E') {
  const draft = routeDraftFromText(text), plan = resolve(draft);
  const intent: RouteProfileIntent = { ...DEFAULT_ROUTE_PROFILE, aircraft, crossings: [
    { point: profilePointKey(plan.waypoints[0]!), relation: 'at', altitudeFt: 0 },
    { point: profilePointKey(plan.waypoints.at(-1)!), relation: 'at', altitudeFt: 0 },
  ] };
  return { draft, plan, intent };
}
test('profile climbs early, holds cruise and descends late to explicit field elevations', () => {
  const { plan, intent } = route();
  for (const point of [plan.waypoints[0]!, plan.waypoints.at(-1)!]) {
    point.layer = 'airports';
    point.feature.properties.elevationFt = 0;
  }
  const result = calculateFlightProfile(plan, intent);
  assert.equal(result.points[0]!.altitudeFt, 0);
  assert.equal(result.points[1]!.altitudeFt, 5500);
  assert.equal(result.points[2]!.altitudeFt, 0);
  assert.deepEqual(result.issues, []);
  assert.ok(result.legs[0]!.path[1]!.distanceNm < 20);
  assert.ok(result.legs[1]!.path.at(-2)!.distanceNm > 90);
  for (const leg of result.legs) for (let i = 1; i < leg.path.length; i++) {
    const a = leg.path[i - 1]!, b = leg.path[i]!, gradient = (b.altitudeFt - a.altitudeFt) / (b.distanceNm - a.distanceNm);
    if (Math.abs(gradient) > 1e-7) assert.ok(Math.abs(b.distanceNm - a.distanceNm -
      verticalDistance(a.altitudeFt, b.altitudeFt, gradient > 0 ? 80 : 100, gradient > 0 ? 600 : 500)) < 1e-7);
  }
});
test('a short route retains a reachable peak instead of drawing impossible cruise', () => {
  const { plan, intent } = route('000000N0000000E 000000N0000500E');
  const result = calculateFlightProfile(plan, intent);
  const length = result.legs[0]!.endNm;
  const up = aircraft.climb.cruise.rateFpm * 60 / aircraft.climb.cruise.iasKt;
  const down = aircraft.descent.rateFpm * 60 / aircraft.descent.iasKt;
  const peakNm = length * down / (up + down);
  const path = result.legs[0]!.path;
  const peak = path.reduce((a, b) => b.altitudeFt > a.altitudeFt ? b : a);
  assert.deepEqual(path[0], { distanceNm: 0, altitudeFt: 0 });
  assert.ok(Math.abs(peak.distanceNm - peakNm) < 1e-7);
  assert.ok(Math.abs(peak.altitudeFt - reachedAltitude(peakNm, 0, 5500, 80, 600)) < .001);
  assert.deepEqual(path.at(-1), { distanceNm: length, altitudeFt: 0 });
  assert.match(result.issues.join(), /Cruise target not reached · default 5,500 ft, closest/);
  assert.ok(Math.max(...result.legs[0]!.path.map(p => p.altitudeFt)) < 5500);
});

test('automatic fixes preserve the continuous profile and consumption without false cruise warnings', () => {
  const whole = route('000000N0000000E 000000N0020000E');
  const divided = route('000000N0000000E 000000N0001000E 000000N0010000E 000000N0015000E 000000N0020000E');
  whole.intent.cruiseAltitudeFt = divided.intent.cruiseAltitudeFt = 11500;
  const a = calculateFlightProfile(whole.plan, whole.intent), b = calculateFlightProfile(divided.plan, divided.intent);
  assert.deepEqual(a.issues, b.issues, 'automatic fixes preserve warnings as well as the path');
  assert.equal(a.issues.length, 1);
  assert.match(a.issues[0]!, /0–11,500 ft between equal crossings/);
  assert.doesNotMatch(a.issues[0]!, /Cruise target not reached/);
  const interpolate = (profile: typeof a, nm: number) => {
    for (const leg of profile.legs) for (let i = 1; i < leg.path.length; i++) {
      const from = leg.path[i - 1]!, to = leg.path[i]!;
      if (nm >= from.distanceNm && nm <= to.distanceNm) return from.altitudeFt +
        (to.altitudeFt - from.altitudeFt) * (nm - from.distanceNm) / (to.distanceNm - from.distanceNm);
    }
    throw new Error('Missing test position');
  };
  for (let nm = 0; nm < a.legs.at(-1)!.endNm; nm += .5) assert.ok(Math.abs(interpolate(a, nm) - interpolate(b, nm)) < .05, 'graph chords agree within 0.05 ft');
  const duration = (profile: typeof a, intent: RouteProfileIntent) => profile.legs.reduce((sum, leg) => sum + profileLegConsumption(leg, intent).minutes!, 0);
  assert.ok(Math.abs(duration(a, whole.intent) - duration(b, divided.intent)) < 1e-7);
  const explicit = calculateFlightProfile(divided.plan, { ...divided.intent, legs: [{ from: profilePointKey(divided.plan.waypoints[0]!),
    to: profilePointKey(divided.plan.waypoints[1]!), altitudeFt: 11500 }] });
  assert.match(explicit.legs[0]!.issue!, /Cruise target not reached .*target 11,500 ft, closest 4,360 ft/);
});

test('adding already satisfied fix and leg bounds leaves the solved flight unchanged', () => {
  // Include airborne starts, field departures, landings and short overhead arrivals.
  const performance = { ...aircraft, cruiseFuelGph: 8 };
  for (const spacing of [1, 3, 10, 30, 45]) {
    const text = [0, spacing, 2 * spacing, 3 * spacing].map(minutes =>
      `000000N${String(Math.floor(minutes / 60)).padStart(3, '0')}${String(minutes % 60).padStart(2, '0')}00E`).join(' ');
    for (const from of [undefined, 0, 4000, 11500]) for (const to of [undefined, 0, 6800, 12500]) {
      const plan = resolve(text);
      for (const [point, field] of [[plan.waypoints[0]!, from], [plan.waypoints.at(-1)!, to]] as const) {
        if (field === undefined) continue;
        point.layer = 'airports';
        point.feature.properties.elevationFt = field;
      }
      for (const cruiseAltitudeFt of [3500, 5500, 9500, 13000]) {
        const intent = { ...DEFAULT_ROUTE_PROFILE, aircraft: performance, cruiseAltitudeFt };
        const base = calculateFlightProfile(plan, intent);
        if (base.legs.some(leg => !leg.path.length)) continue;
        const legs = base.legs.map(leg => {
          const { low, high } = profileAltitudeRange(leg.path)!;
          return { from: profilePointKey(leg.from), to: profilePointKey(leg.to),
            minimumAltitudeFt: Math.floor(low) - 150, maximumAltitudeFt: Math.ceil(high) + 150 };
        });
        const crossings = base.points.map(p => ({ point: profilePointKey(p.point), relation: 'between' as const,
          altitudeFt: Math.floor(p.altitudeFt!) - 200, maximumAltitudeFt: Math.ceil(p.altitudeFt!) + 100 }));
        for (const edit of [{ legs }, { crossings }, { legs, crossings }]) {
          const updated = calculateFlightProfile(plan, { ...intent, ...edit });
          for (const [i, leg] of updated.legs.entries()) {
            const original = base.legs[i]!;
            assert.equal(leg.arrivalStatus, original.arrivalStatus);
            for (const { distanceNm } of [...original.path, ...leg.path]) {
              const actual = profileAltitudeAt(leg.path, distanceNm);
              assert.ok(actual !== null && Math.abs(actual - profileAltitudeAt(original.path, distanceNm)!) < 1e-6);
            }
            assert.deepEqual(profileLegConsumption(leg, intent), profileLegConsumption(original, intent));
          }
        }
      }
    }
  }
});

test('feasible mixed fix constraints and leg overrides retain continuity, bounds and selected rates', () => {
  let seed = 721;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const { plan } = route('000000N0000000E 000000N0000300E 000000N0000600E 000000N0000900E 000000N0001200E 000000N0001500E');
  for (let sample = 0; sample < 200; sample++) {
    const intent: RouteProfileIntent = { ...DEFAULT_ROUTE_PROFILE, aircraft, cruiseAltitudeFt: 2000 + random() * 10000,
      crossings: [], legs: [] };
    const heights = [3000 + random() * 6000], overrides = [];
    for (const leg of plan.legs) {
      const rateFpm = 200 + random() * 1000, iasKt = 60 + random() * 50;
      const up = rateFpm * 60 / planningTas(iasKt, 18000);
      const down = aircraft.descent.rateFpm * 60 / planningTas(aircraft.descent.iasKt, 18000);
      const before = heights.at(-1)!, delta = (random() * (up + down) - down) * leg.distanceNm * .8;
      const after = Math.max(500, Math.min(16000, before + delta)); heights.push(after);
      overrides.push({ from: profilePointKey(leg.from), to: profilePointKey(leg.to),
        ...(random() < .5 ? { altitudeFt: 1000 + random() * 13000 } : {}),
        minimumAltitudeFt: Math.min(before, after) - random() * 500,
        maximumAltitudeFt: Math.max(before, after) + random() * 500,
        climb: { mode: 'custom' as const, performance: { rateFpm, iasKt } } });
    }
    intent.legs = overrides;
    intent.crossings = plan.waypoints.map((point, i) => {
      const relation = i === 0 ? 'at' : (['at', 'above', 'below'] as const)[Math.floor(random() * 3)]!;
      return { point: profilePointKey(point), relation,
        altitudeFt: heights[i]! + (relation === 'above' ? -1 : relation === 'below' ? 1 : 0) * random() * 300 };
    });
    const original = structuredClone(intent), profile = calculateFlightProfile(plan, intent);
    assert.deepEqual(intent, original, 'calculation must not rewrite user intent');
    assert.equal(profile.legs.length, plan.legs.length);
    assert.equal(profile.points.length, plan.waypoints.length);
    for (const [i, leg] of profile.legs.entries()) {
      assert.ok(leg.path.length >= 2, `known-feasible case ${sample}: ${profile.issues.join('; ')}`);
      if (i) assert.ok(Math.abs(leg.path[0]!.altitudeFt - profile.legs[i - 1]!.path.at(-1)!.altitudeFt) < 1e-7);
      const climb = overrides[i]!.climb.performance;
      for (const point of leg.path) assert.ok(Number.isFinite(point.altitudeFt) &&
        point.altitudeFt >= leg.minimumAltitudeFt! - 1e-7 && point.altitudeFt <= leg.maximumAltitudeFt! + 1e-7);
      for (let j = 1; j < leg.path.length; j++) {
        const from = leg.path[j - 1]!, to = leg.path[j]!, length = to.distanceNm - from.distanceNm;
        assert.ok(length > 0);
        const slope = (to.altitudeFt - from.altitudeFt) / length;
        const low = Math.min(from.altitudeFt, to.altitudeFt);
        const up = climb.rateFpm * 60 / planningTas(climb.iasKt, low);
        const down = aircraft.descent.rateFpm * 60 / planningTas(aircraft.descent.iasKt, low);
        assert.ok(slope <= up + 1e-6 && slope >= -down - 1e-6);
      }
    }
    for (const [i, crossing] of intent.crossings.entries()) {
      const altitude = profile.points[i]!.altitudeFt!;
      assert.ok(Number.isFinite(altitude), `case ${sample}: crossing ${i} must have a solved altitude`);
      if (crossing.relation !== 'below') assert.ok(altitude >= crossing.altitudeFt - 1e-7);
      if (crossing.relation !== 'above') assert.ok(altitude <= crossing.altitudeFt + 1e-7);
    }
  }
});
test('crossing inequalities and incoming leg targets remain independent', () => {
  const { plan, intent } = route();
  intent.crossings = [...intent.crossings, { point: profilePointKey(plan.waypoints[1]!), relation: 'below', altitudeFt: 3500 }];
  intent.legs = [{ from: profilePointKey(plan.waypoints[1]!), to: profilePointKey(plan.waypoints[2]!), altitudeFt: 6500 }];
  const result = calculateFlightProfile(plan, intent);
  assert.equal(result.points[1]!.altitudeFt, 3500);
  assert.deepEqual(result.legs.map(l => l.targetFt), [5500, 6500]);
  assert.equal(Math.max(...result.legs[1]!.path.map(p => p.altitudeFt)), 6500);
  intent.crossings = intent.crossings.map(c => c.point === profilePointKey(plan.waypoints[1]!) ? { ...c, relation: 'above', altitudeFt: 7000 } : c);
  assert.equal(calculateFlightProfile(plan, intent).points[1]!.altitudeFt, 7000);
});
test('unreachable crossings remain authored and produce no fabricated path', () => {
  const { plan, intent } = route('000000N0000000E 000000N0000100E');
  intent.crossings = [intent.crossings[0]!, { ...intent.crossings[1]!, altitudeFt: 18000 }];
  const result = calculateFlightProfile(plan, intent);
  assert.match(result.issues[0]!, /exceed/);
  assert.equal(result.points[1]!.anchorOnly, true);
  assert.equal(result.legs[0]!.path.length, 0);
  assert.equal(intent.crossings[1]!.altitudeFt, 18000);
});
test('an impossible crossing isolates its conflicting interval and preserves automatic sections on both sides', () => {
  const { plan, intent } = route('000000N0000000E 000000N0010000E 000000N0020000E 000000N0020100E 000000N0030000E 000000N0040000E');
  intent.crossings = [...intent.crossings,
    { point: profilePointKey(plan.waypoints[2]!), relation: 'at', altitudeFt: 5500 },
    { point: profilePointKey(plan.waypoints[3]!), relation: 'above', altitudeFt: 11500 },
  ];
  const result = calculateFlightProfile(plan, intent);
  assert.deepEqual(result.legs.map(leg => leg.path.length > 0), [true, true, false, true, true]);
  assert.deepEqual(result.points.map(point => point.altitudeFt), [0, 5500, 5500, 11500, 5500, 0]);
  assert.ok(result.issues.some(issue => issue.startsWith(`${plan.waypoints[2]!.ident} → ${plan.waypoints[3]!.ident}:`)));
  assert.equal(result.legs[3]!.path[0]!.altitudeFt, 11500, 'the later section starts at the authored bound');
});
test('a conflict spanning automatic fixes withholds the full incompatible interval', () => {
  const { plan, intent } = route('000000N0000000E 000000N0010000E 000000N0010100E 000000N0010200E 000000N0020000E');
  intent.crossings = [...intent.crossings,
    { point: profilePointKey(plan.waypoints[1]!), relation: 'below', altitudeFt: 5500 },
    { point: profilePointKey(plan.waypoints[3]!), relation: 'above', altitudeFt: 11500 },
  ];
  const result = calculateFlightProfile(plan, intent);
  assert.deepEqual(result.legs.map(leg => leg.path.length > 0), [true, false, false, true]);
  assert.equal(result.points[2]!.altitudeFt, undefined);
  assert.equal(result.points[1]!.altitudeFt, 5500);
  assert.equal(result.points[3]!.altitudeFt, 11500);
});
test('a leg minimum constrains both endpoints and every path segment while adjacent legs remain automatic', () => {
  const { plan, intent } = route('000000N0000000E 000000N0010000E 000000N0020000E 000000N0030000E');
  intent.legs = [{ from: profilePointKey(plan.waypoints[1]!), to: profilePointKey(plan.waypoints[2]!), minimumAltitudeFt: 11500 }];
  const result = calculateFlightProfile(plan, intent);
  assert.deepEqual(result.points.map(point => point.altitudeFt), [0, 11500, 11500, 0]);
  assert.deepEqual(result.legs.map(leg => leg.targetFt), [5500, 5500, 5500], 'the preferred cruise targets remain unchanged');
  assert.ok(result.legs[1]!.path.every(point => point.altitudeFt >= 11500));
  assert.ok(result.legs.every(leg => leg.path.length > 0));
  assert.deepEqual(result.issues, []);
  assert.equal(calculateFlightProfile(plan, { ...intent, legs: [] }).points[1]!.altitudeFt, 5500);
});
test('a leg minimum conflicting with an exact crossing does not erase feasible adjacent legs', () => {
  const { plan, intent } = route('000000N0000000E 000000N0010000E 000000N0020000E 000000N0030000E');
  intent.crossings = [...intent.crossings, { point: profilePointKey(plan.waypoints[2]!), relation: 'at', altitudeFt: 3500 }];
  intent.legs = [{ from: profilePointKey(plan.waypoints[1]!), to: profilePointKey(plan.waypoints[2]!), minimumAltitudeFt: 11500 }];
  const result = calculateFlightProfile(plan, intent);
  assert.deepEqual(result.legs.map(leg => leg.path.length > 0), [true, false, true]);
  assert.match(result.legs[1]!.issue!, /leg minimum 11,500 ft conflicts/);
  assert.equal(result.points[2]!.altitudeFt, 3500);
});

test('a ceiling applies throughout and at both ends, and equal limits keep a leg level', () => {
  const { plan, intent } = route('000000N0000000E 000000N0010000E 000000N0020000E 000000N0030000E');
  const from = profilePointKey(plan.waypoints[1]!), to = profilePointKey(plan.waypoints[2]!);
  intent.cruiseAltitudeFt = 9500;
  intent.crossings = [...intent.crossings, { point: from, relation: 'between', altitudeFt: 5000, maximumAltitudeFt: 6000 }];
  intent.legs = [{ from, to, maximumAltitudeFt: 5500 }];
  assert.ok(isRouteProfileIntent(intent));
  const capped = calculateFlightProfile(plan, intent);
  assert.deepEqual(capped.points.map(p => p.altitudeFt), [0, 5500, 5500, 0]);
  assert.ok(capped.legs[1]!.path.every(p => p.altitudeFt <= 5500));
  assert.equal(capped.legs[1]!.targetFt, 9500);
  assert.equal(calculateFlightProfile(plan, { ...intent, legs: [] }).points[1]!.altitudeFt, 6000);
  const under = calculateFlightProfile(plan, { ...intent, legs: [], cruiseAltitudeFt: 3500 });
  assert.equal(under.points[1]!.altitudeFt, 5000);
  intent.crossings = [...intent.crossings.slice(0, 2), ...[from, to].map(point => ({ point, relation: 'at' as const, altitudeFt: 5500 }))];
  const free = calculateFlightProfile(plan, { ...intent, legs: [] });
  assert.ok(free.legs[1]!.path.some(p => p.altitudeFt === 9500));
  assert.match(free.issues.join(), /between equal crossings/);
  intent.legs = [{ from, to, minimumAltitudeFt: 5500, maximumAltitudeFt: 5500 }];
  const level = calculateFlightProfile(plan, intent);
  assert.deepEqual(level.issues, []);
  assert.ok(level.legs[1]!.path.every(p => p.altitudeFt === 5500));
  const conflict = calculateFlightProfile(plan, { ...intent, legs: [{ from, to, maximumAltitudeFt: 4000 }] });
  assert.match(conflict.issues.join(), /leg maximum 4,000 ft conflicts/);
  assert.deepEqual(conflict.legs.map(l => !!l.path.length), [true, false, true]);
  const disjoint = calculateFlightProfile(plan, { ...intent, crossings: intent.crossings.slice(0, 2),
    legs: [{ from: profilePointKey(plan.waypoints[0]!), to: from, maximumAltitudeFt: 4000 }, ...intent.legs] });
  assert.match(disjoint.issues.join(), /limits do not overlap/);
  assert.ok(!disjoint.legs[0]!.path.length && !disjoint.legs[1]!.path.length);
});

test('overlapping conflicts are reported at every shared fix, with or without an aircraft', () => {
  const { plan } = route('000000N0000000E 000000N0010000E 000000N0020000E 000000N0030000E');
  const legs = plan.legs.map(({ from, to }, i) => ({ from: profilePointKey(from), to: profilePointKey(to),
    ...(i === 1 ? { minimumAltitudeFt: 7000 } : { maximumAltitudeFt: 3000 }) }));
  for (const intent of [{ ...DEFAULT_ROUTE_PROFILE, legs }, { ...DEFAULT_ROUTE_PROFILE, aircraft, legs }]) {
    const profile = calculateFlightProfile(plan, intent);
    assert.deepEqual(profile.issues, plan.waypoints.slice(1, 3).map(p => `${p.ident}: incoming and outgoing leg limits do not overlap`));
    assert.ok(profile.legs.every(leg => !leg.path.length && leg.issue));
  }
});

test('Start and Finish span automatic fixes in either direction and set the onward level', () => {
  const { plan } = route('000000N0000000E 000000N0010000E 000000N0020000E 000000N0030000E');
  const [a, b, c] = plan.waypoints.map(profilePointKey) as [string, string, string];
  for (const [from, to] of [[5500, 7500], [7500, 5500], [5500, 5500]] as const) {
    for (const timing of ['start', 'finish', undefined] as const) {
      const crossings = [
        { point: a, relation: 'level' as const, altitudeFt: from },
        { point: b, relation: 'between' as const, altitudeFt: 5000, maximumAltitudeFt: 8000 },
        { point: c, relation: 'level' as const, altitudeFt: to, ...(timing ? { timing } : {}) },
      ];
      const intent = { ...DEFAULT_ROUTE_PROFILE, aircraft, cruiseAltitudeFt: 11500, crossings };
      assert.ok(isRouteProfileIntent(intent));
      const actual = calculateFlightProfile(plan, intent);
      const early = timing ? timing === 'start' : from < to;
      assert.deepEqual(actual.points.map(p => p.altitudeFt), [from, early ? to : from, to, to]);
      assert.equal(actual.points[2]!.changeFrom?.ident, plan.waypoints[0]!.ident);
      assert.ok(actual.legs.every(leg => leg.path.every(p => p.altitudeFt >= Math.min(from, to) && p.altitudeFt <= Math.max(from, to))));
      assert.deepEqual(actual.issues, []);
      const automatic = calculateFlightProfile(plan, { ...intent, crossings: [crossings[0]!, crossings[2]!] });
      assert.deepEqual(automatic.legs, actual.legs);
    }
  }
});

test('timed changes stay monotone across crossing windows and automatic fixes', () => {
  const { plan } = route('000000N0000000E 000000N0010000E 000000N0020000E 000000N0030000E 000000N0040000E');
  const [a, , b, , c] = plan.waypoints.map(profilePointKey);
  for (const [from, to] of [[5500, 9500], [9500, 5500]] as const)
    for (const timing of ['start', 'finish'] as const)
      for (const relation of ['above', 'below', 'between'] as const)
        for (const altitudeFt of [6000, 7000, 8000, 9000]) {
          const max = altitudeFt + 100;
          const flight = calculateFlightProfile(plan, { ...DEFAULT_ROUTE_PROFILE, aircraft, crossings: [
            { point: a!, relation: 'level', altitudeFt: from },
            { point: b!, relation, altitudeFt, ...(relation === 'between' ? { maximumAltitudeFt: max } : {}) },
            { point: c!, relation: 'level', altitudeFt: to, timing },
          ] });
          const target = timing === 'start' ? to : from;
          const atB = Math.max(relation === 'below' ? -Infinity : altitudeFt,
            Math.min(target, relation === 'above' ? Infinity : relation === 'below' ? altitudeFt : max));
          assert.deepEqual(flight.issues, []);
          assert.deepEqual(flight.points.map(p => p.altitudeFt), [from, timing === 'start' ? atB : from, atB,
            timing === 'start' ? to : atB, to]);
          let previous: number = from;
          for (const leg of flight.legs) for (const p of leg.path) {
            assert.ok((p.altitudeFt - previous) * Math.sign(to - from) >= -1e-6);
            previous = p.altitudeFt;
          }
        }
});

test('a timing choice cannot move an automatic start or turn a one-sided limit into a new cruise', () => {
  const { plan } = route('000000N0000000E 000000N0010000E 000000N0020000E 000000N0030000E');
  const [, b, c] = plan.waypoints.map(profilePointKey);
  const profile = calculateFlightProfile(plan, { ...DEFAULT_ROUTE_PROFILE, aircraft, crossings: [
    { point: b!, relation: 'level', altitudeFt: 7500, timing: 'start' },
    { point: c!, relation: 'below', altitudeFt: 5000 },
  ] });
  assert.deepEqual(profile.points.map(p => p.altitudeFt), [5500, 7500, 5000, 7500]);
  assert.equal(profile.points.at(-1)!.changeFrom?.ident, plan.waypoints[1]!.ident);
  assert.ok(!isRouteProfileIntent({ ...DEFAULT_ROUTE_PROFILE, crossings: [{ point: b, relation: 'above', altitudeFt: 5500, timing: 'start' }] }));
  assert.ok(!isRouteProfileIntent({ ...DEFAULT_ROUTE_PROFILE, crossings: [{ point: b, relation: 'level', altitudeFt: 5500, timing: 'late' }] }));
});

test('a failed change exposes the performance limit separately from the planned path and onward level', () => {
  const { plan } = route('000000N0000000E 000000N0000100E 000000N0000200E 000000N0010000E');
  for (const [from, to] of [[5500, 9500], [9500, 5500]] as const) {
    const climb = to > from;
    const intent = { ...DEFAULT_ROUTE_PROFILE, aircraft, crossings: [
      { point: profilePointKey(plan.waypoints[0]!), relation: 'level' as const, altitudeFt: from },
      { point: profilePointKey(plan.waypoints[2]!), relation: 'level' as const, altitudeFt: to },
    ] };
    const result = calculateFlightProfile(plan, intent);
    const [a, b, c] = result.legs;
    assert.equal(a!.path.length + b!.path.length, 0);
    assert.equal(profileLegConsumption(b!, intent).minutes, null);
    assert.equal(a!.reachablePath!.at(-1)!.altitudeFt, b!.reachablePath![0]!.altitudeFt);
    const reachable = reachedAltitude(b!.endNm, from, to, climb ? 80 : 100, climb ? 600 : 500);
    assert.ok(Math.abs(result.points[2]!.reachableFt! - reachable) < .001);
    assert.equal(result.points[2]!.anchorOnly, true);
    assert.equal(b!.reachablePath!.at(-1)!.altitudeFt, result.points[2]!.reachableFt);
    assert.ok(c!.path.length && c!.path.every(p => p.altitudeFt === to));
  }
});

test('a loose limit cannot move an airborne start to rescue an impossible descent', () => {
  const { plan } = route('000000N0000000E 000000N0000500E');
  const [from, to] = plan.waypoints.map(profilePointKey) as [string, string];
  const end = { point: to, relation: 'at' as const, altitudeFt: 5500 };
  const intent = { ...DEFAULT_ROUTE_PROFILE, aircraft, cruiseAltitudeFt: 9500, crossings: [end] };
  const original = calculateFlightProfile(plan, intent);
  assert.match(original.issues.join(), /lowest reachable/);
  for (const edit of [
    { legs: [{ from, to, minimumAltitudeFt: 3000 }] },
    { legs: [{ from, to, maximumAltitudeFt: 10500 }] },
    { crossings: [{ point: from, relation: 'above' as const, altitudeFt: 3000 }, end] },
  ]) {
    const result = calculateFlightProfile(plan, { ...intent, ...edit });
    assert.deepEqual(result.issues, original.issues);
    assert.deepEqual(result.legs[0]!.path, []);
  }
  const lower = calculateFlightProfile(plan, { ...intent, legs: [{ from, to, maximumAltitudeFt: 6500 }] });
  assert.deepEqual(lower.points.map(p => p.altitudeFt), [6500, 5500]);
});

test('equal crossings at the route ends expose the intervening peak or dip', () => {
  const { plan, intent } = route('000000N0000000E 000000N0010000E');
  const crossings = intent.crossings.map(c => ({ ...c, altitudeFt: 5500 }));
  const profile = (cruiseAltitudeFt: number) => calculateFlightProfile(plan, { ...intent, crossings, cruiseAltitudeFt });
  assert.match(profile(9500).issues.join(), /5,500–9,500 ft between equal crossings/);
  assert.match(profile(3500).issues.join(), /3,500–5,500 ft between equal crossings/);
  assert.deepEqual(profile(5500).issues, []);
  const windows = crossings.map(c => ({ ...c, relation: 'between' as const, maximumAltitudeFt: c.altitudeFt }));
  assert.deepEqual(calculateFlightProfile(plan, { ...intent, crossings: windows, cruiseAltitudeFt: 9500 }).issues, profile(9500).issues);
});

test('a descent that stays above its explicit target reports the closest altitude', () => {
  const { plan, intent } = route('000000N0000000E 000000N0010000E 000000N0010300E 000000N0020000E');
  const leg = plan.legs[1]!;
  const result = calculateFlightProfile(plan, { ...intent, cruiseAltitudeFt: 9500,
    legs: [{ from: profilePointKey(leg.from), to: profilePointKey(leg.to), altitudeFt: 5500 }] });
  assert.match(result.legs[1]!.issue!, /Cruise target not reached .*closest 8,715 ft/);
});
test('unresolved routing estimates between known fixes without changing measured legs', () => {
  const { plan, intent } = route('000000N0000000E UNKNOWN 000000N0010000E 000000N0020000E');
  const result = calculateFlightProfile(plan, intent);
  assert.equal(result.legs.length, 2);
  assert.equal(result.legs[0]!.startNm, 0);
  assert.equal(result.legs[0]!.estimated, true);
  assert.equal(result.legs[1]!.estimated, false);
  assert.ok(result.legs.every(leg => leg.path.length));
  assert.equal(plan.legs.length, 1);
  assert.ok(plan.unresolved.includes('UNKNOWN'));
  const { aircraft: _aircraft, ...without } = intent;
  assert.equal(calculateFlightProfile(plan, without).legs[0]!.path.length, 0);
});
test('missing endpoints never get invented coordinates and unknown ground starts still need an altitude', () => {
  assert.equal(calculateFlightProfile(resolve('UNKNOWN'), { ...DEFAULT_ROUTE_PROFILE, aircraft }).legs.length, 0);
  const { plan, intent } = route('UNKNOWN 000000N0000000E 000000N0010000E UNKNOWN');
  assert.equal(calculateFlightProfile(plan, intent).legs.length, 1);
  const ground = route();
  ground.plan.waypoints[0]!.layer = 'airports';
  assert.match(calculateFlightProfile(ground.plan, { ...ground.intent, crossings: [] }).issues[0]!, /Set a crossing altitude/);
  const floor = calculateFlightProfile(ground.plan, { ...ground.intent, crossings: [], legs: [{
    from: profilePointKey(ground.plan.waypoints[0]!), to: profilePointKey(ground.plan.waypoints[1]!), minimumAltitudeFt: 3000 }] });
  assert.equal(floor.legs[0]!.path.length, 0);
  assert.match(floor.issues.join(), /Set a crossing altitude/);
  const edge = calculateFlightProfile(ground.plan, { ...ground.intent, crossings: [
    { point: profilePointKey(ground.plan.waypoints[0]!), relation: 'above', altitudeFt: 18000 }] });
  assert.equal(edge.points[0]!.altitudeFt, undefined, 'the model ceiling cannot supply a missing field elevation');
  assert.match(edge.issues.join(), /Set a crossing altitude/);
  ground.plan.waypoints.at(-1)!.layer = 'airports';
  const [start, end] = ground.intent.crossings;
  for (const crossings of [[start!], [start!, { ...end!, relation: 'below' as const, altitudeFt: 8000 }]]) {
    const arrival = calculateFlightProfile(ground.plan, { ...ground.intent, crossings });
    assert.equal(arrival.legs.at(-1)?.arrivalStatus, 'unresolved');
    assert.match(arrival.issues.join(), /field elevation unknown/);
  }
  assert.equal(calculateFlightProfile(ground.plan, ground.intent).legs.at(-1)?.arrivalStatus, undefined);
});
test('repeated fixes have independent keys and reversed legs never inherit a target', () => {
  const { draft, plan, intent } = route('000000N0000000E 000000N0010000E 000000N0000000E');
  assert.notEqual(profilePointKey(plan.waypoints[0]!), profilePointKey(plan.waypoints[2]!));
  intent.legs = [{ from: profilePointKey(plan.waypoints[0]!), to: profilePointKey(plan.waypoints[1]!), altitudeFt: 7500 }];
  const reversed = resolve({ entries: [...draft.entries].reverse(), profile: intent });
  assert.equal(calculateFlightProfile(reversed).orphaned, 1);
  assert.ok(calculateFlightProfile(reversed).legs.every(l => l.targetFt === 5500));
});
test('profile persistence guard rejects malformed values and duplicate constraints', () => {
  const { intent } = route();
  assert.ok(isRouteProfileIntent(intent));
  assert.equal(isRouteProfileIntent({ ...intent, cruiseAltitudeFt: Infinity }), false);
  assert.equal(isRouteProfileIntent({ ...intent, climbMode: ['cruise'] }), false);
  assert.equal(isRouteProfileIntent({ ...intent, crossings: [{ ...intent.crossings[0], relation: ['at'] }] }), false);
  assert.equal(isRouteProfileIntent({ ...intent, crossings: [...intent.crossings, intent.crossings[0]] }), false);
  assert.equal(isRouteProfileIntent({ ...intent, aircraft: { ...aircraft, descent: { iasKt: 0, rateFpm: 500 } } }), false);
  assert.ok(isRouteProfileIntent({ ...intent, legs: [{ from: 'a', to: 'b', climb: { mode: 'vy' } }] }));
  assert.ok(isRouteProfileIntent({ ...intent, legs: [{ from: 'a', to: 'b', minimumAltitudeFt: 11500 }] }));
  for (const minimumAltitudeFt of [-1501, 18001, NaN, Infinity, '11500', null]) {
    assert.equal(isRouteProfileIntent({ ...intent, legs: [{ from: 'a', to: 'b', minimumAltitudeFt }] }), false);
    assert.equal(isRouteProfileIntent({ ...intent, legs: [{ from: 'a', to: 'b', maximumAltitudeFt: minimumAltitudeFt }] }), false);
  }
  assert.equal(isRouteProfileIntent({ ...intent, legs: [{ from: 'a', to: 'b', minimumAltitudeFt: 6000, maximumAltitudeFt: 5000 }] }), false);
  for (const maximumAltitudeFt of [undefined, 4000, 19000, '8000'])
    assert.equal(isRouteProfileIntent({ ...intent, crossings: [{ point: 'a', relation: 'between', altitudeFt: 5000, maximumAltitudeFt }] }), false);
  assert.equal(isRouteProfileIntent({ ...intent, legs: [{ from: 'a', to: 'b' }] }), false);
  assert.equal(isRouteProfileIntent({ ...intent, legs: [{ from: 'a', to: 'b', climb: { mode: 'custom', performance: { iasKt: 80, rateFpm: 0 } } }] }), false);
});

test('a leg climb override changes its climb gradient without changing adjacent legs or descent', () => {
  const { plan, intent } = route();
  const original = calculateFlightProfile(plan, intent);
  const changed = calculateFlightProfile(plan, { ...intent, legs: [{ from: profilePointKey(plan.waypoints[0]!),
    to: profilePointKey(plan.waypoints[1]!), climb: { mode: 'vy' } }] });
  assert.ok(changed.legs[0]!.path[1]!.distanceNm < original.legs[0]!.path[1]!.distanceNm, 'Vy reaches cruise sooner for this aircraft');
  assert.deepEqual(changed.legs[1]!.path, original.legs[1]!.path);
  assert.deepEqual(changed.legs.map(leg => leg.targetFt), [5500, 5500]);
  assert.deepEqual(changed.legs.map(leg => leg.climb.mode), ['vy', 'cruise']);
});
test('custom climb performance is local and participates in crossing feasibility', () => {
  const { plan, intent } = route('000000N0000000E 000000N0001000E');
  const crossing = { point: profilePointKey(plan.waypoints[1]!), relation: 'at' as const, altitudeFt: 10000 };
  intent.crossings = [intent.crossings[0]!, crossing];
  assert.ok(calculateFlightProfile(plan, intent).issues.some(issue => issue.includes('exceed')));
  const result = calculateFlightProfile(plan, { ...intent, legs: [{ from: profilePointKey(plan.waypoints[0]!),
    to: profilePointKey(plan.waypoints[1]!), climb: { mode: 'custom', performance: { iasKt: 80, rateFpm: 1800 } } }] });
  assert.equal(result.points[1]!.altitudeFt, 10000);
  assert.equal(aircraft.climb.cruise.rateFpm, 600, 'the aircraft library snapshot is unchanged');
});
test('missing selected climb data stays explicit instead of silently substituting a different preset', () => {
  const { plan, intent } = route();
  const result = calculateFlightProfile(plan, { ...intent, legs: [{ from: profilePointKey(plan.waypoints[0]!),
    to: profilePointKey(plan.waypoints[1]!), climb: { mode: 'vx' } }] });
  assert.equal(result.legs[0]!.path.length, 0);
  assert.ok(result.issues.some(issue => issue.includes('selected climb performance is unavailable')));
});
test('legacy global climb becomes explicit existing legs while future legs default to cruise climb', () => {
  const { draft, plan, intent } = route();
  const existing: RouteProfileIntent = { ...intent, climbMode: 'vy', legs: [{ from: profilePointKey(plan.waypoints[1]!),
    to: profilePointKey(plan.waypoints[2]!), altitudeFt: 6500, climb: { mode: 'custom', performance: { iasKt: 90, rateFpm: 450 } } }] };
  const migrated = migrateRouteProfileClimb({ ...draft, profile: existing }, plan);
  assert.equal(migrated.profile!.climbMode, undefined);
  assert.ok(isRouteProfileIntent(migrated.profile));
  assert.deepEqual(calculateFlightProfile(resolve(migrated)).legs.map(leg => leg.path), calculateFlightProfile(plan, existing).legs.map(leg => leg.path));
  assert.deepEqual(calculateFlightProfile(resolve(migrated)).legs.map(leg => leg.climb.mode), ['vy', 'custom']);
  const extended = resolve({ ...migrated, entries: [...migrated.entries, ...routeDraftFromText('000000N0030000E').entries] });
  assert.equal(calculateFlightProfile(extended).legs.at(-1)!.climb.mode, 'cruise');
  assert.equal(migrateRouteProfileClimb(migrated, extended), migrated, 'normalization settles after one migration');
  const cruise = migrateRouteProfileClimb({ ...draft, profile: { ...intent, climbMode: 'cruise' } }, plan);
  assert.equal(cruise.profile!.climbMode, undefined);
  assert.deepEqual(cruise.profile!.legs, []);
  const full = { ...draft, profile: { ...existing, legs: Array.from({ length: 2000 }, (_, i) =>
    ({ from: String(i), to: String(i + 1), altitudeFt: 5500 })) } };
  assert.ok(isRouteProfileIntent(full.profile));
  assert.equal(migrateRouteProfileClimb(full, plan), full, 'an oversized migration must leave the readable draft intact');
});

const airports: FeatureCollectionResponse = { type: 'FeatureCollection',
  meta: { layer: 'airports', revision: 'test', returned: 3, truncated: false },
  features: ['KAAA', 'KMPI', 'KZZZ'].map((ident, index) => ({ type: 'Feature', id: ident,
    properties: { ident, elevationFt: [100, 1694, 300][index]! },
    geometry: { type: 'Point', coordinates: [index * 2, 0] },
  })),
};
const resolveAirports = createRouteResolver([airports]);
const cruiseIntent: RouteProfileIntent = { ...DEFAULT_ROUTE_PROFILE, aircraft, cruiseAltitudeFt: 11500 };
test('permissive crossings preserve both field anchors, path and consumption', () => {
  const plan = resolveAirports('KAAA KZZZ');
  const intent = { ...DEFAULT_ROUTE_PROFILE, aircraft: { ...aircraft, cruiseFuelGph: 8 } };
  const original = calculateFlightProfile(plan, intent);
  assert.deepEqual(original.points.map(p => p.altitudeFt), [100, 300]);
  for (const waypoint of plan.waypoints) {
    const point = profilePointKey(waypoint);
    for (const crossing of [
      { point, relation: 'above', altitudeFt: waypoint.feature.properties.elevationFt! },
      { point, relation: 'below', altitudeFt: 8500 },
      { point, relation: 'between', altitudeFt: 0, maximumAltitudeFt: 8500 },
    ] as const) {
      const actual = calculateFlightProfile(plan, { ...intent, crossings: [crossing] });
      assert.deepEqual(actual, original);
      assert.deepEqual(profileLegConsumption(actual.legs[0]!, intent), profileLegConsumption(original.legs[0]!, intent));
    }
  }
  const overhead = calculateFlightProfile(plan, { ...intent, crossings: plan.waypoints.map(p =>
    ({ point: profilePointKey(p), relation: 'at' as const, altitudeFt: 4000 })) });
  assert.deepEqual(overhead.points.map(p => p.altitudeFt), [4000, 4000]);
  assert.equal(overhead.legs[0]!.arrivalStatus, 'overhead');
});

const iap: RouteApproach = { kind: 'approach', source: 'chart', airportId: 'KMPI', procedureId: 'iap', name: 'Approach', cycle: '2609' };
const sid: RouteDeparture = { kind: 'departure', source: 'nasr', airportId: 'KMPI', procedureId: 'sid', ident: 'SID', name: 'Departure', effectiveDate: '2026-09-03', transition: 'FIX' };
const star: RouteArrival = { ...sid, kind: 'arrival', procedureId: 'star', ident: 'STAR', name: 'Arrival' };
function airportProfile(selections: { approach?: RouteApproach; departure?: RouteDeparture; arrival?: RouteArrival } = {}) {
  const plan = resolveAirports(routeDraftFromText('KAAA KMPI KZZZ'));
  // Keep the measured legs to isolate the operation-intent rule from procedure expansion.
  plan.entries = plan.entries.map((entry, i) => i === 1 ? { ...entry, ...selections } : entry);
  return calculateFlightProfile(plan, cruiseIntent).points.map(point => point.altitudeFt);
}
test('intermediate KMPI remains a cruise fix; only default first and last airports use ground elevations', () => {
  assert.deepEqual(airportProfile(), [100, 11500, 300]);
});
test('an intentional ground stop resets a maintained level to the route cruise for the next departure', () => {
  const plan = resolveAirports('KAAA 000000N0010000E KMPI 000000N0030000E KZZZ');
  plan.entries = plan.entries.map((entry, i) => i === 2 ? { ...entry, departure: sid } : entry);
  const profile = calculateFlightProfile(plan, { ...cruiseIntent, crossings: [
    { point: profilePointKey(plan.waypoints[1]!), relation: 'level', altitudeFt: 4500 }] });
  assert.deepEqual(profile.points.map(p => p.altitudeFt), [11500, 4500, 1694, 11500, 300]);
  assert.equal(profile.points[3]!.changeFrom, undefined);
});
test('selected IAP and SID replace their own endpoint fallback independently', () => {
  assert.deepEqual(airportProfile({ approach: iap }), [100, 1694, 11500]);
  assert.deepEqual(airportProfile({ departure: sid }), [11500, 1694, 300]);
  assert.deepEqual(airportProfile({ approach: iap, departure: sid }), [11500, 1694, 11500]);
});
test('an onward climb cannot lift an intermediate ground stop, even after an unsolved leg', () => {
  const plan = resolveAirports('KAAA KMPI 000000N0020500E');
  plan.entries = plan.entries.map((entry, i) => i === 1 ? { ...entry, departure: sid } : entry);
  const [a, b, c] = plan.waypoints.map(profilePointKey) as [string, string, string];
  const floor = calculateFlightProfile(plan, { ...cruiseIntent, legs: [{ from: b, to: c, minimumAltitudeFt: 7000 }] });
  assert.equal(floor.points[1]!.altitudeFt, 1694);
  assert.ok(floor.legs[0]!.path.length);
  assert.match(floor.legs[1]!.issue!, /leg minimum/);
  const restart = calculateFlightProfile(plan, { ...cruiseIntent, legs: [{ from: a, to: b, maximumAltitudeFt: 1000 }],
    crossings: [{ point: c, relation: 'at', altitudeFt: 9500 }] });
  assert.equal(restart.points[1]!.altitudeFt, 1694);
  assert.match(restart.legs[1]!.issue!, /highest reachable/);
  assert.ok(restart.legs.every(leg => !leg.path.length));
});
test('STAR alone does not imply landing and STAR plus IAP uses the selected approach airport', () => {
  assert.deepEqual(airportProfile({ arrival: star }), [100, 11500, 300]);
  assert.deepEqual(airportProfile({ arrival: star, approach: iap }), [100, 1694, 11500]);
});
test('an explicit crossing still overrides the automatic enroute airport altitude', () => {
  const plan = resolveAirports(routeDraftFromText('KAAA KMPI KZZZ'));
  const profile = calculateFlightProfile(plan, { ...cruiseIntent,
    crossings: [{ point: profilePointKey(plan.waypoints[1]!), relation: 'at', altitudeFt: 7500 }],
  });
  assert.equal(profile.points[1]!.altitudeFt, 7500);
});

// Fixed regression geometry, not a current navigation feed. Airport/MOD coordinates:
// https://www.airnav.com/airport/KOAK, /airport/MPI, /airport/KMMH and
// https://www.airnav.com/cgi-bin/navaid-info?id=MOD&name=MODESTO&type=VOR.DME
// ALTAM: https://opennav.com/waypoint/US/ALTAM
// CAINS (rounded): https://airportguide.com/search/airspace-fix/name/C/?page=2
const mammothReferences: FeatureCollectionResponse[] = [
  { type: 'FeatureCollection', meta: { layer: 'airports', revision: 'profile-regression', returned: 3, truncated: false }, features: [
    { type: 'Feature', id: 'KOAK', properties: { ident: 'KOAK', elevationFt: 9 }, geometry: { type: 'Point', coordinates: [-122.2211506, 37.7212614] } },
    { type: 'Feature', id: 'KMPI', properties: { ident: 'KMPI', elevationFt: 2254.2 }, geometry: { type: 'Point', coordinates: [-120.0395278, 37.5108611] } },
    { type: 'Feature', id: 'KMMH', properties: { ident: 'KMMH', elevationFt: 7134.8 }, geometry: { type: 'Point', coordinates: [-118.83875, 37.6240556] } },
  ] },
  { type: 'FeatureCollection', meta: { layer: 'fixes', revision: 'profile-regression', returned: 2, truncated: false }, features: [
    { type: 'Feature', id: 'ALTAM', properties: { ident: 'ALTAM' }, geometry: { type: 'Point', coordinates: [-121.7470944, 37.8121722] } },
    { type: 'Feature', id: 'CAINS', properties: { ident: 'CAINS' }, geometry: { type: 'Point', coordinates: [-119.3662, 37.3237] } },
  ] },
  { type: 'FeatureCollection', meta: { layer: 'navaids', revision: 'profile-regression', returned: 1, truncated: false }, features: [
    { type: 'Feature', id: 'MOD', properties: { ident: 'MOD' }, geometry: { type: 'Point', coordinates: [-120.9578686, 37.6273744] } },
  ] },
];
test('KOAK ALTAM MOD KMPI CAINS coordinate KMMH retains automatic altitudes with a late 11500 ft minimum', () => {
  const plan = createRouteResolver(mammothReferences)('KOAK ALTAM MOD KMPI CAINS 374151N1190040W KMMH');
  const intent: RouteProfileIntent = { ...DEFAULT_ROUTE_PROFILE, cruiseAltitudeFt: 11500,
    aircraft: { ...aircraft, climb: { cruise: { iasKt: 80, rateFpm: 500 } } } };
  const before = calculateFlightProfile(plan, intent);
  const reverse = createRouteResolver(mammothReferences)('KMMH CAINS KOAK');
  assert.match(calculateFlightProfile(reverse, { ...intent, cruiseAltitudeFt: 5500 }).issues.join(), /descends from field elevation/);
  const low = calculateFlightProfile(plan, { ...intent, cruiseAltitudeFt: 5500 });
  assert.match(low.issues.join(), /climbs to field elevation/);
  assert.equal(low.legs.at(-1)!.arrivalStatus, 'unresolved');
  const underground = calculateFlightProfile(plan, { ...intent, crossings: [{
    point: profilePointKey(plan.waypoints.at(-1)!), altitudeFt: 5500, relation: 'below' }] });
  assert.match(underground.issues.join(), /below field elevation/);
  assert.equal(underground.legs.at(-1)!.path.length, 0);
  assert.equal(underground.points.at(-1)!.altitudeFt, undefined);
  assert.equal(before.points.length, 7);
  const altam = reachedAltitude(plan.legs[0]!.distanceNm, 9, 11500, 80, 500);
  assert.ok(altam < 11500);
  assert.ok(Math.abs(before.points[1]!.altitudeFt! - altam) < .001, 'ALTAM uses altitude-dependent TAS at 80 KIAS / 500 fpm');
  assert.equal(before.points[3]!.altitudeFt, 11500, 'KMPI is an overflight');
  const coordinate = profilePointKey(plan.waypoints[5]!);
  for (const constraint of [
    { crossings: [{ point: coordinate, relation: 'above' as const, altitudeFt: 11500 }] },
    { legs: [{ from: profilePointKey(plan.waypoints[4]!), to: coordinate, minimumAltitudeFt: 11500 }] },
  ]) {
    const result = calculateFlightProfile(plan, { ...intent, ...constraint });
    assert.ok(result.legs.every(leg => leg.path.length > 0));
    assert.deepEqual(result.points.slice(0, 5), before.points.slice(0, 5));
    assert.equal(result.points[5]!.altitudeFt, 11500);
    const final = result.legs[5]!, arrival = result.points[6]!.altitudeFt!;
    assert.ok(Math.abs(arrival - reachedAltitude(final.endNm - final.startNm, 11500, 7134.8, 100, 500)) < .001);
    assert.match(final.issue!, /KMMH: arrive at .* above field elevation · selected descent 500 ft\/min/);
    assert.equal(final.estimated, false, 'a reachable descent is a solid resolved leg');
    const duration = profileLegConsumption(final, intent).minutes!;
    assert.ok(Math.abs((11500 - arrival) / duration - 500) < 1e-7, 'the requested descent rate is preserved');
    assert.ok(result.legs[4]!.path.every(point => point.altitudeFt >= 11500));
    const recovered = calculateFlightProfile(plan, { ...intent, ...constraint,
      aircraft: { ...intent.aircraft!, descent: { iasKt: 100, rateFpm: 1000 } } });
    assert.ok(recovered.legs.every(leg => leg.path.length > 0), 'a feasible descent recalculates the entire profile');
    assert.equal(recovered.points[6]!.altitudeFt, 7134.8);
    assert.equal(recovered.legs[5]!.issue, undefined);
    const requiredLanding = calculateFlightProfile(plan, { ...intent, ...constraint,
      crossings: [...('crossings' in constraint ? constraint.crossings : []),
        { point: profilePointKey(plan.waypoints[6]!), relation: 'at', altitudeFt: 7134.8 }] });
    assert.equal(requiredLanding.legs[5]!.path.length, 0, 'an explicit crossing remains a hard constraint');
  }
});
