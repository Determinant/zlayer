import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateFlightProfile, createRouteResolver, DEFAULT_ROUTE_PROFILE, profileLegConsumption,
  type ProfileLeg, type RouteProfileIntent } from '../src/index.js';

const intent: RouteProfileIntent = { ...DEFAULT_ROUTE_PROFILE, cruiseAltitudeFt: 0, aircraft: {
  id: 'test', name: 'Test', cruiseTasKt: 120, cruiseFuelGph: 8,
  climb: { cruise: { iasKt: 60, rateFpm: 600, fuelGph: 12 }, vy: { iasKt: 60, rateFpm: 800, fuelGph: 18 } },
  descent: { iasKt: 100, rateFpm: 500, fuelGph: 6 },
} };
const base = calculateFlightProfile(createRouteResolver([])('000000N0000000E 000000N0010000E'), intent).legs[0]!;
const leg: ProfileLeg = { ...base, startNm: 0, endNm: 50, path: [
  { distanceNm: 0, altitudeFt: 0 }, { distanceNm: 10, altitudeFt: 6000 },
  { distanceNm: 30, altitudeFt: 6000 }, { distanceNm: 50, altitudeFt: 0 },
] };
test('time and fuel integrate vertical rates, cruise speed and phase flows', () => {
  // Selected rates give 10 min climb and 12 min descent; cruise takes 10 min.
  // Fuel: 2 + 4/3 + 1.2 US gallons, independent of the default cruise altitude.
  const result = profileLegConsumption(leg, intent);
  assert.equal(result.minutes, 32);
  assert.ok(Math.abs(result.gallons! - (2 + 4 / 3 + 1.2)) < 1e-12);
  const split = { ...leg, path: [...leg.path.slice(0, 2), { distanceNm: 20, altitudeFt: 6000 }, ...leg.path.slice(2)] };
  assert.deepEqual(profileLegConsumption(split, intent), result, 'waypoint-independent integration does not change with extra vertices');
});
test('phase fuel inherits cruise, while explicit zero and named/custom climb choices remain distinct', () => {
  const inherited = { ...intent, aircraft: { ...intent.aircraft!, climb: { cruise: { iasKt: 60, rateFpm: 600 } },
    descent: { iasKt: 100, rateFpm: 500, fuelGph: 0 } } };
  assert.ok(Math.abs(profileLegConsumption(leg, inherited).gallons! - 8 / 3) < 1e-12);
  assert.ok(Math.abs(profileLegConsumption({ ...leg, climb: { mode: 'vy' } }, intent).gallons! - (2.25 + 4 / 3 + 1.2)) < 1e-12);
  assert.ok(Math.abs(profileLegConsumption({ ...leg, climb: { mode: 'custom', performance: { iasKt: 60, rateFpm: 600 } } }, intent).gallons! - (8 / 3 + 1.2)) < 1e-12);
});
test('missing fuel never removes time, and unavailable paths or aircraft never fabricate consumption', () => {
  const { cruiseFuelGph: _fuel, ...aircraft } = intent.aircraft!;
  const { aircraft: _aircraft, ...withoutAircraft } = intent;
  const noFuel = { ...intent, aircraft };
  assert.deepEqual(profileLegConsumption(leg, noFuel), { minutes: 32, gallons: null });
  assert.deepEqual(profileLegConsumption({ ...leg, path: [] }, intent), { minutes: null, gallons: null });
  assert.deepEqual(profileLegConsumption(leg, withoutAircraft), { minutes: null, gallons: null });
  assert.deepEqual(profileLegConsumption({ ...leg, climb: { mode: 'vx' } }, intent), { minutes: null, gallons: null });
  assert.deepEqual(profileLegConsumption({ ...leg, path: [leg.path[0]!] }, noFuel), { minutes: 0, gallons: 0 });
});
