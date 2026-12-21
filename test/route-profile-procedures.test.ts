import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isTerminalProceduresData, type FeatureCollectionResponse, type TerminalProceduresData } from '@zlayer/contracts';
import { calculateFlightProfile, calculateWindFlight, codedTerminalSelection, createRouteResolver, DEFAULT_ROUTE_PROFILE, distanceNm, profileLegConsumption, profilePointKey, terminalPaths,
  routeDraftFromText, routeTrip, stillAirLegs, type AircraftPerformance, type RouteApproach, type RoutePlan } from '@zlayer/domain';
import { navLogRows } from './helpers/navlog';
import maneuvers from '../packages/domain/test/fixtures/approach-maneuvers.json';
import coded from './fixtures/coded-terminal-procedures.json';

const terminal: unknown = JSON.parse(readFileSync(new URL('./fixtures/route-approach-legs.json', import.meta.url), 'utf8'));
assert.ok(isTerminalProceduresData(terminal));
const terminalData = terminal;
const airports: FeatureCollectionResponse = { type: 'FeatureCollection',
  meta: { layer: 'airports', revision: 'test', returned: 1, truncated: false },
  features: [{ type: 'Feature', id: 'KSFO', properties: { ident: 'KSFO', elevationFt: 13 },
    geometry: { type: 'Point', coordinates: [-122.375, 37.619] } }],
};
const aircraft: AircraftPerformance = { id: 'test', name: 'Test', cruiseTasKt: 120,
  climb: { cruise: { iasKt: 80, rateFpm: 600 } }, descent: { iasKt: 100, rateFpm: 500 } };
const intent = { ...DEFAULT_ROUTE_PROFILE, aircraft };
const approach: RouteApproach = { kind: 'approach', source: 'cifp', airportId: 'KSFO', procedureId: 'KSFO:I28R',
  name: 'ILS OR LOC RWY 28R', cycle: '2609',
  entry: { routeId: 'KSFO:I28R', transitionId: 'transition:ARCHI', name: 'ARCHI', effectiveDate: '2026-09-03' } };
function route(transitionId: string, text = '370000N1220000W KSFO 380000N1220000W', data = terminalData) {
  const draft = routeDraftFromText(text);
  return createRouteResolver([airports], undefined, data)({ ...draft, entries: draft.entries.map(entry =>
    entry.text === 'KSFO' ? { ...entry, approach: { ...approach, entry: { ...approach.entry!, transitionId } } } : entry) });
}
const length = (coordinates: [number, number][]) => coordinates.slice(1).reduce((sum, p, i) => sum + distanceNm(coordinates[i]!, p), 0);
function assertContinuous(plan: RoutePlan) {
  const profile = calculateFlightProfile(plan, intent);
  assert.ok(profile.legs.length > 0);
  assert.ok(profile.legs.every(leg => leg.path.length > 0), JSON.stringify(profile.issues));
  for (const [i, leg] of profile.legs.entries()) if (i) {
    const previous = profile.legs[i - 1]!;
    assert.equal(previous.to, leg.from);
    assert.equal(previous.path.at(-1)!.distanceNm, leg.path[0]!.distanceNm);
    assert.ok(Math.abs(previous.path.at(-1)!.altitudeFt - leg.path[0]!.altitudeFt) < 1e-7);
    assert.deepEqual(previous.coordinates.at(-1), leg.coordinates[0]);
  }
  return profile;
}

test('a level hold cannot separate incompatible limits at the same fix', () => {
  const plan = route('transition:ARCHI'), profile = calculateFlightProfile(plan, intent);
  const index = profile.legs.findIndex(leg => leg.hold);
  const inbound = profile.legs[index - 1]!, outbound = profile.legs[index + 1]!;
  const fix = profilePointKey(inbound.to);
  const legs = [{ from: profilePointKey(inbound.from), to: fix, maximumAltitudeFt: 3000 },
    { from: fix, to: profilePointKey(outbound.to), minimumAltitudeFt: 7000 }];
  for (const settings of [DEFAULT_ROUTE_PROFILE, intent]) {
    const result = calculateFlightProfile(plan, { ...settings, legs });
    assert.match(result.issues.join(), /VIKYU: incoming and outgoing leg limits do not overlap/);
    assert.ok(result.legs.slice(index - 1, index + 2).every(leg => !leg.path.length && !leg.performanceGap));
    if (settings.aircraft) assert.ok(result.legs[index - 2]!.path.length);
  }
});

for (const entry of ['transition:ARCHI', 'vectors']) test(`profile follows the selected ${entry} approach and one level hold circuit`, async () => {
  const plan = route(entry), original = structuredClone(plan);
  const profile = assertContinuous(plan);
  const runway = profile.points.find(p => p.point.ident === 'RW28R')!;
  assert.ok(Math.abs(runway.altitudeFt! - 13) < 1e-7, 'the selected runway uses the airport field elevation estimate');
  const hold = profile.legs.find(leg => leg.hold)!;
  const depiction = plan.approachDepictions!.find(item => item.kind === 'hold')!;
  assert.equal(profile.legs.filter(leg => leg.hold).length, 1);
  assert.deepEqual(hold.coordinates, depiction.coordinates);
  assert.ok(Math.abs(hold.endNm - hold.startNm - length(depiction.coordinates)) < 1e-9);
  assert.equal(hold.from, hold.to);
  assert.equal(hold.estimated, true);
  assert.ok(hold.path.every(p => p.altitudeFt === hold.path[0]!.altitudeFt), 'one circuit stays at its arrival altitude');
  assert.ok(profile.legs.at(-1)!.endNm > plan.distanceNm, 'estimated profile distance includes the hold');
  assert.equal(navLogRows(plan, null).rows.at(-1)!.totalNm, plan.distanceNm, 'table distance retains its measured meaning');
  assert.equal(profile.points.some(p => p.point.ident === 'KSFO'), false, 'no airport marker is flown after the missed hold');
  assert.deepEqual(plan, original, 'profile calculation never modifies measured route geometry');
  if (entry === 'vectors') assert.equal(profile.legs[0]!.estimated, true, 'the displayed VTF connection is explicitly estimated');
  const calm = await calculateWindFlight({ ...plan, profile: intent }, 0,
    async points => points.map(() => ({ eastKt: 0, northKt: 0 })), new AbortController().signal);
  assert.equal(calm.legs.length, profile.legs.length);
  for (const [i, leg] of calm.legs.entries()) {
    assert.equal(leg.windCoverage, 1, `forecast ETA remains available through the hold and estimated connections: leg ${i}`);
    assert.ok(Math.abs(leg.minutes! - profileLegConsumption(profile.legs[i]!, intent).minutes!) < 1e-7);
  }
});

test('trip totals stop before a trailing missed approach and keep an onward route intact', () => {
  const plan = { ...route('transition:ARCHI', '370000N1220000W KSFO'), profile: intent };
  const { rows, destination } = navLogRows(plan, null);
  assert.equal(destination?.waypoint.ident, 'RW28R');
  assert.ok(destination!.totalNm < rows.at(-1)!.totalNm);
  assert.ok(destination!.totalConsumption.minutes! > 0);
  const profile = calculateFlightProfile(plan);
  const legs = stillAirLegs(profile, intent).map((leg, index) => ({
    ...leg, windCoverage: profile.legs[index]!.to.approachPhase === 'missed' ? 0 : .75,
  }));
  assert.ok(legs.some(leg => leg.windCoverage === 0 && leg.minutes));
  assert.ok(Math.abs(routeTrip(plan, profile, legs).windCoverage! - .75) < 1e-9);
  const onward = navLogRows(route('transition:ARCHI'), null);
  assert.equal(onward.destination, onward.rows.at(-1));
});

test('unresolved enroute entries use explicit direct estimates after a procedure', () => {
  const plan = route('vectors', '370000N1220000W KSFO UNKNOWN 380000N1220000W 390000N1220000W');
  const profile = assertContinuous(plan);
  const estimate = profile.legs.find(leg => leg.from.ident === 'VIKYU' && leg.to.source.tokenIndex === 3)!;
  assert.ok(estimate.estimated);
  assert.ok(plan.unresolved.includes('UNKNOWN'));
  assert.equal(plan.legs.some(leg => leg.from === estimate.from && leg.to === estimate.to), false);
});

test('a missed approach retains the displayed open maneuver before its estimated connection', () => {
  const data: unknown = { type: 'ZLayerTerminalProcedures', metadata: {
    effectiveDate: maneuvers.metadata.effectiveDate, source: maneuvers.metadata.source,
  }, procedures: [], approaches: maneuvers };
  assert.ok(isTerminalProceduresData(data));
  const navigation = structuredClone(airports);
  navigation.features[0] = { type: 'Feature', id: 'KLAN', properties: { ident: 'KLAN', elevationFt: 861 },
    geometry: { type: 'Point', coordinates: [-84.59, 42.78] } };
  const draft = routeDraftFromText('420000N0840000W KLAN');
  const plan = createRouteResolver([navigation], undefined, data)({ ...draft, entries: draft.entries.map((entry, i) => i ? {
    ...entry, approach: { ...approach, airportId: 'KLAN', procedureId: 'KLAN:I28L', name: 'ILS OR LOC RWY 28L',
      entry: { ...approach.entry!, routeId: 'KLAN:I28L', transitionId: 'vectors' } },
  } : entry) });
  const profile = assertContinuous(plan);
  const prefix = plan.terminalPaths![0]!.spans.find(span => span.assumptions.includes('open-termination'))!;
  const leg = profile.legs.find(leg => leg.from.ident === 'RW28L' && leg.to.ident === 'UNSUN')!;
  assert.equal(leg.estimated, true);
  assert.deepEqual(leg.coordinates.slice(0, prefix.coordinates.length), prefix.coordinates);
  assert.ok(leg.endNm - leg.startNm > distanceNm(leg.from.feature.geometry.coordinates, leg.to.feature.geometry.coordinates));
});

test('a non-runway MAP never inherits field elevation, and authored runway crossings take precedence', () => {
  const data = structuredClone(terminal);
  const procedure = data.approaches!.procedures.find(p => p.id === 'KSFO:I28R')!;
  procedure.final.find(leg => leg.fix?.ident === 'RW28R')!.fix!.ident = 'MAPFX';
  const plan = route('transition:ARCHI', undefined, data);
  assert.equal(calculateFlightProfile(plan, intent).points.find(p => p.point.ident === 'MAPFX')!.altitudeFt, 5500);
  const normal = route('transition:ARCHI'), runway = normal.waypoints.find(point => point.ident === 'RW28R')!;
  const profile = calculateFlightProfile(normal, { ...intent,
    crossings: [{ point: profilePointKey(runway), relation: 'at', altitudeFt: 500 }] });
  assert.ok(Math.abs(profile.points.find(p => p.point === runway)!.altitudeFt! - 500) < 1e-7);
});

test('published curved legs retain their full geometry and measured length', () => {
  const data = structuredClone(terminal);
  const procedure = data.approaches!.procedures.find(p => p.id === 'KSFO:I28R')!;
  procedure.transitions = [];
  procedure.final = [
    { path: 'IF', fix: { ident: 'START', role: 'IAF', coordinate: [0, .1] } },
    { path: 'RF', fix: { ident: 'END', coordinate: [.1, 0] }, center: [0, 0], turn: 'R' },
  ];
  const plan = route('final:0', 'KSFO', data), profile = assertContinuous(plan);
  assert.equal(profile.legs[0]!.estimated, false);
  assert.deepEqual(profile.legs[0]!.coordinates, plan.legs[0]!.geometry);
  assert.equal(profile.legs[0]!.endNm, plan.distanceNm);
  assert.ok(profile.legs[0]!.endNm > 9.4);
});

test('ordinary approach descent does not warn about missing cruise, while an authored leg target does', () => {
  const plan = route('vectors'), settings = { ...intent, cruiseAltitudeFt: 2500 };
  assert.deepEqual(calculateFlightProfile(plan, settings).issues, []);
  const final = plan.legs.find(leg => leg.to.ident === 'RW28R')!;
  const changed = calculateFlightProfile(plan, { ...settings, legs: [{ from: profilePointKey(final.from),
    to: profilePointKey(final.to), altitudeFt: 6500 }] });
  assert.ok(changed.issues.some(issue => issue.includes('Cruise target not reached') && issue.includes('6,500 ft')));
});

test('SID and STAR profile geometry preserves shared airway endpoints and unknown departure elevation', () => {
  assert.ok(isTerminalProceduresData(coded));
  const data: TerminalProceduresData = coded;
  const navigation: FeatureCollectionResponse = { ...airports, features: ['KSJC', 'KSNA'].map((ident, i) => ({
    type: 'Feature', id: ident, properties: { ident, elevationFt: i ? 56 : 62 },
    geometry: { type: 'Point', coordinates: i ? [-117.868, 33.676] : [-121.929, 37.362] },
  })) };
  const selection = (ident: string, runway: string, transition: string) => {
    const procedure = data.codedProcedures!.procedures.find(p => p.ident === ident)!;
    const path = terminalPaths(procedure).find(p => p.runway === runway && p.transition === transition)!;
    return codedTerminalSelection(procedure, path, data.metadata.effectiveDate);
  };
  const airway = { type: 'ZLayerAirways' as const, metadata: coded.metadata, airways: [{ id: 'test:V1', ident: 'V1', points: ['VLREE', 'ELLBC'],
    segments: [{ sequence: 1, from: 'VLREE', to: 'ELLBC', gap: false }] }] };
  const draft = routeDraftFromText('KSJC V1 KSNA');
  const departure = selection('SPTNS1', 'RW30L', 'VLREE'), arrival = selection('OHSEA3', 'RW20R', 'ELLBC');
  assert.ok(departure.kind === 'departure' && arrival.kind === 'arrival');
  const entries = draft.entries.map((entry, i) => i === 0 ? { ...entry, departure } : i === 2 ? { ...entry, arrival } : entry);
  const plan = createRouteResolver([navigation], airway, data)({ entries });
  const profile = assertContinuous(plan);
  assert.equal(profile.points[0]!.altitudeFt, 62);
  assert.equal(profile.points.at(-1)!.altitudeFt, 56);
  assert.ok(profile.issues.some(issue => issue.includes('TECKY: planned 5,500 ft conflicts with published ≥ 13,000 ft')));
  assert.ok(!profile.issues.some(issue => issue.includes('FL300')), 'flight levels are not MSL bounds');
  for (const ident of ['VLREE', 'ELLBC']) {
    const point = plan.waypoints.find(p => p.ident === ident)!;
    assert.equal(profile.points.filter(p => p.point === point).length, 1);
    assert.ok(plan.terminalPaths!.some(path => path.waypoints.includes(point)));
  }
  delete navigation.features[0]!.properties.elevationFt;
  const unknown = calculateFlightProfile(createRouteResolver([navigation], airway, data)({ entries }), intent);
  assert.ok(unknown.issues.some(issue => issue.includes('Set a crossing altitude at RW30L')));
});
