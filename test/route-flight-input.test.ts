import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateWindFlight, createRouteResolver, profilePointKey, routeDraftFromText } from '@zlayer/domain';
import { bindRouteFlight, routeFlightInput } from '../src/layers/routes/flight-input';
import { setImmediate as tick } from 'node:timers/promises';
import { createFlightScheduler } from '../src/layers/routes/flight-scheduler';
import { navLogRows } from './helpers/navlog';

const resolve = createRouteResolver([]);
const draft = { ...routeDraftFromText('000000N0000000E 000000N0010000E 000000N0000000E'), profile: {
  cruiseAltitudeFt: 5500, crossings: [], legs: [], aircraft: { id: 'test', name: 'Test', cruiseTasKt: 120, cruiseFuelGph: 8,
    climb: { cruise: { iasKt: 80, rateFpm: 500 } }, descent: { iasKt: 100, rateFpm: 500 } },
} };

test('equivalent reference reloads retain the wind solution and bind repeated occurrences to current rows', async () => {
  const original = resolve(draft), reloaded = resolve(draft);
  reloaded.waypoints[1]!.feature.properties.name = 'Updated display name';
  const before = routeFlightInput(original), after = routeFlightInput(reloaded);
  assert.notEqual(original.revision, reloaded.revision);
  assert.equal(before.key, after.key);
  const flight = await calculateWindFlight(original, 0, async points => points.map(() => ({ eastKt: 30, northKt: 10 })), new AbortController().signal);
  const bound = bindRouteFlight(flight, after.baseline.profile);
  bound.profile.points.forEach((p, i) => assert.equal(p.point, after.baseline.profile.points[i]!.point));
  bound.profile.legs.forEach((leg, i) => {
    assert.equal(leg.from, after.baseline.profile.legs[i]!.from);
    assert.equal(leg.to, after.baseline.profile.legs[i]!.to);
    assert.equal(leg.path, flight.profile.legs[i]!.path);
  });
  const rows = (plan: typeof original, value: typeof flight) => navLogRows(plan, null, 0, value.profile, value.legs).rows
    .map(row => [row.groundspeedKt, row.heading, row.legConsumption, row.totalConsumption]);
  assert.deepEqual(rows(reloaded, bound), rows(original, flight));
});

test('geometry, ground elevations, performance and constraints invalidate retained flight calculations', () => {
  const plan = resolve(draft);
  plan.waypoints[0]!.layer = 'airports'; plan.waypoints[0]!.feature.properties.elevationFt = 100;
  const original = routeFlightInput(plan).key;
  for (const change of [
    (p: typeof plan) => { p.waypoints[1]!.feature.geometry.coordinates[0] += .01; },
    (p: typeof plan) => { p.waypoints[0]!.feature.properties.elevationFt = 150; },
    (p: typeof plan) => { p.profile = { ...p.profile!, cruiseAltitudeFt: 6500 }; },
    (p: typeof plan) => { p.profile!.aircraft!.climb.cruise.rateFpm = 600; },
    (p: typeof plan) => { p.profile!.aircraft!.cruiseFuelGph = 10; },
    (p: typeof plan) => { p.profile = { ...p.profile!, crossings: [{ point: profilePointKey(p.waypoints[1]!), relation: 'below', altitudeFt: 6000 }] }; },
    (p: typeof plan) => { p.profile = { ...p.profile!, legs: [{ from: profilePointKey(p.waypoints[0]!), to: profilePointKey(p.waypoints[1]!), minimumAltitudeFt: 0 }] }; },
  ]) {
    const changed = structuredClone(plan); change(changed);
    assert.notEqual(routeFlightInput(changed).key, original);
  }
});

test('wind scheduler coalesces pending requests, enforces a fixed deadline and ignores late providers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const input = routeFlightInput(resolve(draft));
  const pending: Array<() => void> = [], events: Array<number | string> = [];
  const scheduler = createFlightScheduler(input, points => new Promise(accept => {
    pending.push(() => accept({ samples: points.map(() => null), runTime: 0, stale: false }));
  }), outcome => events.push('error' in outcome ? outcome.error : outcome.request.departureTime));
  scheduler.refresh({ departureTime: 1 });
  scheduler.refresh({ departureTime: 2 });
  scheduler.refresh({ departureTime: 3 });
  assert.equal(pending.length, 1);
  pending.shift()!(); await tick();
  assert.deepEqual(events, [1]);
  pending.shift()!(); await tick();
  assert.deepEqual(events, [1, 3]);
  scheduler.refresh({ departureTime: 4 });
  t.mock.timers.tick(179_999);
  scheduler.refresh({ departureTime: 5 });
  t.mock.timers.tick(1); await tick();
  scheduler.refresh({ departureTime: 6 });
  pending.shift()!(); await tick();
  assert.deepEqual(events, [1, 3, 'Wind calculation timed out']);
  assert.equal(pending.length, 0);
  scheduler.dispose();
});

test('disposing a flight scheduler cancels sampling and prevents all further publication', async () => {
  let cancelled = false;
  const scheduler = createFlightScheduler(routeFlightInput(resolve(draft)), (_points, signal) => new Promise(() => {
    signal.addEventListener('abort', () => { cancelled = true; });
  }), () => assert.fail('disposed flight published a result'));
  scheduler.refresh({ departureTime: 1 });
  scheduler.dispose();
  await tick();
  assert.ok(cancelled);
});

test('a wind solve cannot combine different forecast runs across iterations', async () => {
  let runTime = 0;
  const results: string[] = [];
  const scheduler = createFlightScheduler(routeFlightInput(resolve(draft)), async points => ({
    samples: points.map(() => ({ eastKt: 25, northKt: 0 })), runTime: ++runTime, stale: false,
  }), outcome => results.push('error' in outcome ? outcome.error : 'mixed'));
  scheduler.refresh({ departureTime: 1 });
  await tick();
  scheduler.dispose();
  assert.equal(runTime, 2);
  assert.match(results[0]!, /forecast changed/);
});
