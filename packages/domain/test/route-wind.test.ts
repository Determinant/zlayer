import assert from 'node:assert/strict';
import test from 'node:test';
import { windTriangle } from '../src/route-wind.js';

const fromWind = (direction: number, speed: number) => ({ eastKt: -speed * Math.sin(direction * Math.PI / 180), northKt: -speed * Math.cos(direction * Math.PI / 180) });
const near = (actual: number, expected: number, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

// Independently captured from archive/2024-spring/da40-computer/src/e6b.ts.
// Its ASA worked examples use wind FROM and a common true-north reference.
test('heading, WCA and GS match the archived DA40 E6B worked examples', () => {
  for (const [course, tas, direction, speed, heading, gs, wca] of [
    [90, 125, 230, 18, 95.31098070204575, 138.2521721174348, 5.310980702045754],
    [300, 165, 240, 38, 288.49530249226063, 142.68487869927728, -11.504697507739365],
    [150, 140, 40, 43, 133.224651934439, 148.74899354218445, -16.775348065561047],
    [20, 180, 330, 25, 13.89245202400491, 162.9086183443216, -6.1075479759950895],
    [260, 225, 110, 18, 257.7075572240442, 240.40838521046223, -2.2924427759558057],
    [360, 120, 270, 20, 350.4059317731395, 118.32159566199232, -9.594068226860486],
  ] as const) {
    const result = windTriangle(course, tas, fromWind(direction, speed))!;
    near(result.heading, heading); near(result.groundspeedKt, gs);
    near((result.heading - course + 540) % 360 - 180, wca);
    near(result.tailwindKt, -speed * Math.cos((direction - course) * Math.PI / 180));
    const wind = fromWind(direction, speed), radians = Math.PI / 180;
    near(tas * Math.sin(result.heading * radians) + wind.eastKt, gs * Math.sin(course * radians));
    near(tas * Math.cos(result.heading * radians) + wind.northKt, gs * Math.cos(course * radians));
  }
});

test('tangent wind triangles retain forward progress but reject zero progress and excess crosswind', () => {
  const tangent = windTriangle(0, 10, fromWind(135, Math.sqrt(200)))!;
  near(tangent.heading, 90); near(tangent.groundspeedKt, 10);
  // The E6B also has a reverse-facing root in a tailwind faster than TAS;
  // route planning chooses the forward-facing (higher GS) solution.
  near(windTriangle(0, 10, fromWind(180, 20))!.groundspeedKt, 30);
  for (let course = 0; course < 360; course += 15) for (const offset of [-90, -45, 0, 45, 90]) {
    assert.equal(windTriangle(course, 120, fromWind(course + offset, 120)), null, 'roundoff cannot create a nearly infinite flight time');
  }
  assert.equal(windTriangle(0, 10, { eastKt: 10.000001, northKt: 10 }), null);
  assert.equal(windTriangle(0, 100, { eastKt: NaN, northKt: 0 }), null);
  near(windTriangle(-90, 120, { eastKt: 0, northKt: 0 })!.heading, 270);
});
