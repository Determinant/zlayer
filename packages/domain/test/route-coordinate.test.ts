import assert from 'node:assert/strict';
import test from 'node:test';
import { createRouteResolver, normalizeRouteCoordinate, parseRouteCoordinate, restoreRouteCoordinate, routeCoordinateFeature, routeDraftFromText,
  routeDraftText, routeTokensFromText } from '../src/index.js';

test('GPS coordinates round to seconds, carry minutes/degrees, and wrap map world copies', () => {
  for (const [coordinate, token] of [
    [[-122.5, 37.25], '371500N1223000W'],
    [[122.5, -37.25], '371500S1223000E'],
    [[237.5, 37.25], '371500N1223000W'],
    [[-482.5, 37.25], '371500N1223000W'],
    [[-122.999999, 37.999999], '380000N1230000W'],
    [[0, 0], '000000N0000000E'],
    [[180, 90], '900000N1800000W'],
  ] as const) {
    const feature = routeCoordinateFeature([...coordinate]);
    assert.equal(feature.properties.ident, token);
    assert.deepEqual(parseRouteCoordinate(token), feature);
    assert.deepEqual(routeTokensFromText(`DCT ${token.toLowerCase()}`), [token]);
    assert.equal(feature.id, undefined, 'coordinates must not create unresolved navigation pins');
  }
  for (const coordinate of [[NaN, 0], [0, Infinity], [0, 90.00001]] as const) {
    assert.throws(() => routeCoordinateFeature([...coordinate]), RangeError);
  }
});

test('map and typed positions round half-second ties consistently in both hemispheres', () => {
  for (const sign of [1, -1]) {
    const latitude = sign * 68.08375, longitude = sign * 156.80125;
    const expected = sign > 0 ? '680502N1564805E' : '680502S1564805W';
    assert.equal(routeCoordinateFeature([longitude, latitude]).properties.ident, expected);
    assert.equal(normalizeRouteCoordinate(`${latitude}, ${longitude}`), expected);
  }
  assert.equal(normalizeRouteCoordinate('68.08374999, 156.80124999'), '680501N1564804E');
});

test('coordinate routes resolve and remain editable without any navigation collections', () => {
  const resolve = createRouteResolver([]);
  const draft = routeDraftFromText('371500N1223000W 380000N1230000W 390000N1240000W');
  for (const plan of [resolve(draft), resolve(routeDraftText(draft))]) {
    assert.deepEqual(plan.issues, []);
    assert.deepEqual(plan.waypoints.map(point => point.feature.geometry.coordinates), [
      [-122.5, 37.25], [-123, 38], [-124, 39],
    ]);
    assert.equal(plan.legs.length, 2);
    assert.ok(plan.distanceNm > 100);
    assert.ok(plan.waypoints.every(point => point.edit?.kind === 'waypoint'));
    assert.ok(plan.legs.every(leg => leg.edit?.kind === 'leg'));
  }
  const pinned = resolve('371500N1223000W', { 0: 'missing-feature' });
  assert.equal(pinned.waypoints.length, 0, 'missing explicit pins never fall back to coordinates');
});

test('ForeFlight, Leidos and Google Maps aliases each produce one canonical waypoint', () => {
  const cases = {
    '374529N1223030W': ['374529n/1223030w', '37° 45′ 29″ N 122° 30′ 30″ W'],
    '374500N1223100W': ['3745N12231W', '3745N/12231W'],
    '444900N0732200W': ['4449N/7322W', '4449/07322', '44497322'],
    '444900S0732200E': ['4449S7322E'],
    '440000N0730000W': ['44N073W'],
    '440000N0732200W': ['44N07322W'],
    '444900N0730000W': ['4449N073W'],
    '123400S0095900E': ['1234s/00959e'],
    '900000N1800000E': ['9000N/18000E'],
    '000000S0000000W': ['0000S00000W'],
    '360036N0754012W': ['36.01n/75.67w', '36.01/-75.67'],
    '360051N0754004W': ['360051N/-0754004W', '360051/-0754004', '3600514N/07540044W'],
    '360051N0754004E': ['360051/0754004'],
    '360051N0754005W': ['3600514/-07540045'],
    '360052N0754004W': ['3600.86N/07540.07W', '3600.86/-07540.07'],
    '412412N0021027E': ['41.40338, 2.17403', `41°24'12.2"N 2°10'26.5"E`, '41 24.2028, 2 10.4418'],
    '374524N1223030W': ['N37°45.4′ W122°30.5′'],
    '374500S1223000W': ['−37.75, -122.5'],
    '000730S0001500E': ['-0.125 0.25'],
    '900000S1800000E': ['-89.999999, +179.999999'],
    '900000S1800000W': ['-90, -180'],
  };
  for (const [expected, aliases] of Object.entries(cases)) for (const input of aliases) {
    assert.equal(normalizeRouteCoordinate(input), expected, input);
    assert.deepEqual(routeTokensFromText(input), [expected], input);
  }
});

test('coordinate boundaries preserve adjacent fixes, separators and radials', () => {
  assert.deepEqual(routeTokensFromText('KSFO/374529N/1223030W..DCT,3745N12231W>KSJC-UNKNOWN'),
    ['KSFO', '374529N1223030W', '374500N1223100W', 'KSJC', 'UNKNOWN']);
  assert.deepEqual(routeTokensFromText('3745N/12231W/1234S/00959E'), ['374500N1223100W', '123400S0095900E']);
  assert.deepEqual(routeTokensFromText('KSFO 37.75, -122.5\nPYE/285/54.1 DCT 37 30.0, -122 15.0 3745N12231W KSJC'),
    ['KSFO', '374500N1223000W', 'PYE/285/54.1', '373000N1221500W', '374500N1223100W', 'KSJC']);
  assert.deepEqual(routeTokensFromText('N12/090/10 1W2/123/123 S12 123/456'), ['N12/090/10', '1W2/123/123', 'S12', '123', '456']);
  assert.deepEqual(routeTokensFromText('KSFO-3745N12231W-KSJC/36.01/-75.67'),
    ['KSFO', '374500N1223100W', 'KSJC', '360036N0754012W']);
  assert.equal(normalizeRouteCoordinate('37.5, -122.5 DCT KSFO'), undefined);
});

test('invalid and incomplete coordinate pairs remain visible and break route connectivity', () => {
  const resolve = createRouteResolver([]);
  for (const token of [
    '910000N1220000W', '900001N1220000W', '370000N1810000W', '376000N1220000W', '370060N1220000W',
    '370000N1226000W', '370000N1220060W', '370000X1220000W', '9100N/12200W', '900001N/1220000W', '3700N18100W',
    '3760N12200W', '370060N/1220000W', '370000N/1226000W', '3700N/12200', '3700N/', '3700N/1220000W', '370000N/12200W',
    '90.00001, -120.5', '180.50, 37.1', '-37.5, -180.000001', '37.5N/-122.5E', '+37.5S/122.5W',
    '3760.00N/12200.00W', '37°45′60″N 122°10′00″W', '37 60.000, -122 00.000', '37.5N/122.5',
  ]) {
    assert.equal(normalizeRouteCoordinate(token), undefined, token);
    const plan = resolve(`371500N1223000W ${token} 380000N1230000W`);
    assert.deepEqual(plan.unresolved, [token]);
    assert.equal(plan.legs.length, 0, token);
  }
});

test('saved GPS selections recover their encoded coordinates without changing navigation features', () => {
  const feature = parseRouteCoordinate('350000N1190535W')!;
  for (const coordinates of [[-119.091796875, 34.99850370014629], [feature.geometry.coordinates[0] + 360, 35]]) {
    const saved = JSON.parse(JSON.stringify({ ...feature, geometry: { type: 'Point', coordinates } }));
    assert.deepEqual(restoreRouteCoordinate(saved), feature);
    assert.deepEqual(saved.geometry.coordinates, coordinates, 'restoration does not mutate the saved feature');
  }
  assert.equal(restoreRouteCoordinate(feature), feature);
  const named = { ...feature, properties: { kind: 'fix', ident: feature.properties.ident! } };
  assert.equal(restoreRouteCoordinate(named), named);
  const invalid = { ...feature, properties: { kind: 'coordinate', ident: 'invalid' } };
  assert.equal(restoreRouteCoordinate(invalid), invalid);
});
