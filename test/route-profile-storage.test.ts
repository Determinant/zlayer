import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateFlightProfile, createRouteResolver, DEFAULT_ROUTE_PROFILE, MAX_FUEL_FLOW_GPH, profilePointKey, routeDraftFromText, type AircraftPerformance, type RouteDraft } from '@zlayer/domain';
import { altitudeRows, crossingFields, crossingFromFields, editAltitudes } from '../src/layers/routes/altitude-edit';
import { appendRouteText, moveRouteEntry, replaceRouteText } from '../src/layers/routes/draft';
import { parseRouteDraft } from '../src/layers/routes/draft-storage';
import { changeRouteStash, readRouteStash, savedRoute, editSavedDraft } from '../src/layers/routes/stash';
import { changeAircraft, readAircraft } from '../src/layers/routes/aircraft-storage';

function storage() { const values = new Map<string, string>(); return {
  getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); },
}; }
const aircraft: AircraftPerformance = { id: 'test', name: 'Test aircraft', cruiseTasKt: 120,
  climb: { cruise: { iasKt: 80, rateFpm: 600 } }, descent: { iasKt: 100, rateFpm: 500 } };
test('route edits, parsing, resolution and stash retain the aircraft snapshot and altitude intent', () => {
  const base = routeDraftFromText('000000N0000000E 000000N0010000E'), plan = createRouteResolver([])(base);
  const draft: RouteDraft = { ...base, profile: { ...DEFAULT_ROUTE_PROFILE, aircraft, legs: [{ from: profilePointKey(plan.waypoints[0]!),
    to: profilePointKey(plan.waypoints[1]!), minimumAltitudeFt: 11500, climb: { mode: 'custom', performance: { iasKt: 90, rateFpm: 450 } } }] } };
  const restored = parseRouteDraft(JSON.parse(JSON.stringify(draft)))!;
  assert.deepEqual(restored, draft);
  assert.deepEqual(createRouteResolver([])(restored).profile, draft.profile);
  assert.equal(appendRouteText(draft, '000000N0020000E').profile, draft.profile);
  assert.equal(moveRouteEntry(draft, draft.entries[0]!.id, draft.entries[1]!.id).profile, draft.profile);
  assert.equal(replaceRouteText(draft, draft.entries[0]!.id, '000000N0030000E').profile, draft.profile);
  assert.equal(editSavedDraft(draft, '000000N0000000E 000000N0020000E').profile, draft.profile);
  const saved = storage(); changeRouteStash(() => [savedRoute('Test route', draft)], saved);
  assert.deepEqual(readRouteStash(saved)[0]!.draft.profile, draft.profile);
  assert.equal(parseRouteDraft({ ...draft, profile: { ...draft.profile, cruiseAltitudeFt: '5500' } }), undefined);
});
test('Min/Max and timing round-trip, keeping independent saved leg settings until reset', () => {
  const draft = routeDraftFromText('000000N0000000E 000000N0010000E 000000N0020000E');
  const plan = createRouteResolver([])(draft);
  const [from, to] = plan.waypoints.map(profilePointKey) as [string, string];
  const intent = { ...DEFAULT_ROUTE_PROFILE, aircraft, legs: [{ from, to, altitudeFt: 6000, minimumAltitudeFt: 3000 }] };
  const row = altitudeRows(calculateFlightProfile(plan, intent), intent).get(plan.waypoints[1]!)!;
  for (const [min, max] of [['', ''], ['0', ''], ['', '7000'], ['4500', '6500'], ['5000', '5000']] as const) {
    const entry = crossingFromFields(min, max, 'finish');
    const edited = editAltitudes(intent, row, entry, { mode: 'vy' });
    assert.deepEqual(crossingFields(edited.crossings[0]), { min, max });
    assert.equal(edited.crossings[0]?.timing, min && min === max ? 'finish' : undefined);
    assert.deepEqual(edited.legs, [{ ...intent.legs[0], climb: { mode: 'vy' } }]);
    const restored = parseRouteDraft(JSON.parse(JSON.stringify({ ...draft, profile: edited })))!.profile!;
    assert.deepEqual(restored, edited);
    const saved = altitudeRows(calculateFlightProfile(plan, restored), restored).get(plan.waypoints[1]!)!;
    assert.deepEqual(editAltitudes(restored, saved, undefined, undefined, true), { ...DEFAULT_ROUTE_PROFILE, aircraft });
  }
});

test('while migration waits, crossing edits preserve inherited climbs and choosing Cruise overrides Vy', () => {
  const plan = createRouteResolver([])('000000N0000000E 000000N0010000E UNKNOWN');
  const intent = { ...DEFAULT_ROUTE_PROFILE, climbMode: 'vy' as const };
  const row = altitudeRows(calculateFlightProfile(plan, intent), intent).get(plan.waypoints[1]!)!;
  assert.equal(row.leg?.climb.mode, 'vy');
  const edit = crossingFromFields('7000', '7000');
  assert.deepEqual(editAltitudes(intent, row, edit, row.override?.climb).legs, []);
  const cruise = editAltitudes(intent, row, edit, { mode: 'cruise' });
  assert.equal(calculateFlightProfile(plan, cruise).legs[0]!.climb.mode, 'cruise');
  assert.deepEqual(editAltitudes(DEFAULT_ROUTE_PROFILE, row, edit, { mode: 'cruise' }).legs, []);
});

test('aircraft library checks stale writes, preserves unrelated entries and rejects unreadable data', () => {
  const saved = storage();
  changeAircraft(aircraft, undefined, saved);
  const updated = { ...aircraft, name: 'Updated aircraft' };
  changeAircraft(updated, aircraft, saved);
  assert.throws(() => changeAircraft(aircraft, aircraft, saved), /another window/);
  changeAircraft({ ...aircraft, id: 'second' }, undefined, saved);
  changeAircraft(undefined, updated, saved);
  assert.deepEqual(readAircraft(saved).map(a => a.id), ['second']);
  saved.setItem('zlayer-plugin:routes:aircraft', '{bad data');
  assert.throws(() => changeAircraft(aircraft, undefined, saved));
  assert.equal(saved.getItem('zlayer-plugin:routes:aircraft'), '{bad data');
});
test('mixed speed references survive aircraft, draft and stash saves and reject ambiguous speeds', () => {
  const saved = storage();
  const mixed: AircraftPerformance = { name: 'Mixed', id: 'mixed', cruiseIasKt: 120,
    climb: { cruise: { tasKt: 90, rateFpm: 600 }, vy: { iasKt: 80, rateFpm: 700 }, vx: { tasKt: 60, rateFpm: 500 } },
    descent: { tasKt: 110, rateFpm: 500 } };
  changeAircraft(aircraft, undefined, saved);
  changeAircraft(mixed, undefined, saved);
  assert.deepEqual(readAircraft(saved), [aircraft, mixed]);
  const performance = { tasKt: 84, rateFpm: 550, fuelGph: 12 };
  const leg = { from: 'KSFO', to: 'KSJC', climb: { mode: 'custom' as const, performance } };
  const draft = { ...routeDraftFromText('KSFO KSJC'), profile: { ...DEFAULT_ROUTE_PROFILE, aircraft: mixed, legs: [leg] } };
  changeRouteStash(() => [savedRoute('Mixed speeds', draft)], saved);
  assert.deepEqual(readRouteStash(saved)[0]!.draft, draft);
  for (const invalid of [{ ...mixed, cruiseTasKt: 120 }, { ...mixed, cruiseIasKt: '120' },
    { ...mixed, cruiseIasKt: undefined }, { ...mixed, cruiseIasKt: 501 }, { ...mixed, descent: { ...mixed.descent, iasKt: 110 } },
    { ...mixed, descent: { tasKt: 401, rateFpm: 1000 } }]) {
    assert.equal(parseRouteDraft({ ...draft, profile: { ...draft.profile, aircraft: invalid } }), undefined);
  }
  assert.equal(parseRouteDraft({ ...draft, profile: { ...draft.profile, legs: [{ ...leg,
    climb: { mode: 'custom', performance: { ...performance, iasKt: 84 } } }] } }), undefined);
});

test('optional fuel flows survive aircraft and route saves without materializing inherited values', () => {
  const saved = storage();
  changeAircraft(aircraft, undefined, saved);
  assert.deepEqual(readAircraft(saved), [aircraft], 'old aircraft need no fuel migration');
  const fueled: AircraftPerformance = { ...aircraft, cruiseFuelGph: 9.5,
    climb: { cruise: { ...aircraft.climb.cruise, fuelGph: 12.2 }, vy: { iasKt: 70, rateFpm: 700 },
      vx: { iasKt: 60, rateFpm: 600, fuelGph: MAX_FUEL_FLOW_GPH } },
    descent: { ...aircraft.descent, fuelGph: 0 } };
  changeAircraft(fueled, aircraft, saved);
  assert.deepEqual(readAircraft(saved), [fueled]);
  assert.equal(readAircraft(saved)[0]!.climb.vy!.fuelGph, undefined);
  const customLeg = { from: 'KSFO', to: 'KSJC', climb: { mode: 'custom' as const,
    performance: { ...aircraft.climb.cruise, fuelGph: MAX_FUEL_FLOW_GPH } } };
  const draft: RouteDraft = { ...routeDraftFromText('KSFO KSJC'),
    profile: { ...DEFAULT_ROUTE_PROFILE, aircraft: fueled, legs: [customLeg] } };
  assert.deepEqual(parseRouteDraft(JSON.parse(JSON.stringify(draft))), draft);
  changeRouteStash(() => [savedRoute('Fuel settings', draft)], saved);
  assert.deepEqual(readRouteStash(saved)[0]!.draft, draft);
  for (const fuel of [-1, MAX_FUEL_FLOW_GPH + 0.01, 1_000_000, NaN, Infinity, '9.5', null]) {
    for (const invalid of [{ ...fueled, cruiseFuelGph: fuel }, { ...fueled, descent: { ...fueled.descent, fuelGph: fuel } },
      ...(['cruise', 'vy', 'vx'] as const).map((phase): unknown => ({ ...fueled,
        climb: { ...fueled.climb, [phase]: { ...fueled.climb[phase], fuelGph: fuel } } }))]) {
      assert.throws(() => changeAircraft(invalid as AircraftPerformance, fueled, saved), /valid aircraft/);
      assert.equal(parseRouteDraft({ ...draft, profile: { ...draft.profile, aircraft: invalid } }), undefined);
    }
    assert.equal(parseRouteDraft({ ...draft, profile: { ...draft.profile, legs: [{ ...customLeg,
      climb: { ...customLeg.climb, performance: { ...customLeg.climb.performance, fuelGph: fuel } } }] } }), undefined);
  }
  assert.deepEqual(readAircraft(saved), [fueled], 'invalid fuel leaves the saved record untouched');
  const ceiling = { ...fueled, cruiseFuelGph: MAX_FUEL_FLOW_GPH };
  changeAircraft(ceiling, fueled, saved);
  assert.deepEqual(readAircraft(saved), [ceiling], 'the upper boundary is inclusive');
  changeAircraft(aircraft, ceiling, saved);
  assert.deepEqual(readAircraft(saved), [aircraft], 'clearing optional fuel removes the overrides');
});
