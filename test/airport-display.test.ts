import assert from 'node:assert/strict';
import test from 'node:test';
import type { FeatureCollectionResponse, GeoPointFeature } from '@zlayer/contracts';
import { airportDisplayData } from '../src/layers/navdata/map/airport-display';

const airport = (id: string, coordinates: [number, number], longestRunwayFt: number, extra = {}): GeoPointFeature => ({
  type: 'Feature', id, geometry: { type: 'Point', coordinates },
  properties: { kind: 'airport', ident: id, icaoId: id, facilityType: 'A', use: 'PU', towered: true, longestRunwayFt, ...extra },
});
const collection = (features: GeoPointFeature[]): FeatureCollectionResponse => ({ type: 'FeatureCollection', features,
  meta: { layer: 'airports', revision: 'test', returned: features.length, truncated: false } });
const zooms = (data: FeatureCollectionResponse) => Object.fromEntries(airportDisplayData(data).features.map(f => [f.id!, f.properties.mapAirportMinZoom]));

test('density keeps sparse airports at overview zoom while prioritizing busy fields in crowded areas', () => {
  const data = collection([
    airport('KSMO', [-118.45, 34.02], 3500), airport('KLAX', [-118.4, 33.94], 12000),
    airport('REMOTE', [-105, 40], 3000, { towered: false }),
    airport('ZUUU', [103.95, 30.576], 0, { referenceSource: 'awc-station', mapStationTaf: true }),
    airport('ZSPD', [121.8, 31.146], 0, { referenceSource: 'awc-station', mapStationTaf: true }),
    airport('HELIPAD', [-110, 36], 0, { facilityType: 'H' }),
  ]);
  const before = structuredClone(data), display = airportDisplayData(data), z = zooms(data);
  assert.equal(z.KLAX, 3); assert.ok(Number(z.KSMO) > 3);
  assert.equal(z.REMOTE, 3, 'sparse small airports need no arbitrary regional cutoff');
  assert.equal(z.ZUUU, 3); assert.equal(z.ZSPD, 3);
  assert.equal(z.HELIPAD, 10, 'other facility types remain close-view detail');
  assert.equal(airportDisplayData(data), display, 'navigation and weather share one projection');
  assert.deepEqual(data, before, 'source records remain unmodified');
  assert.deepEqual(zooms(collection([...data.features].reverse())), z, 'source order does not change winners');
  assert.deepEqual(zooms(collection(data.features.map(f => ({ ...f, properties: { ...f.properties,
    country: 'CN', flightCategory: 'IFR' } })))), z,
  'country and weather do not affect density');
});

test('published flight movements beat runway length and TAF/identifier ties in the same density cell', () => {
  const us = zooms(collection([
    airport('KMHR', [-121.4, 38.5], 11300), airport('KPAO', [-121.4, 38.5], 2443),
  ]));
  assert.equal(us.KPAO, 3, 'the busier GA airport wins despite its much shorter runway');
  assert.equal(us.KMHR, 10);
  const international = zooms(collection(['ZSHC', 'ZSPD'].map(id => airport(id, [121, 31], 0,
    { referenceSource: 'awc-station', mapStationTaf: true }))));
  assert.equal(international.ZSPD, 3, 'actual traffic resolves the old equal-TAF/alphabetical tie');
  assert.equal(international.ZSHC, 10);
});

test('planning priority balances travel activity and missing international traffic', () => {
  for (const [preferred, secondary] of [
    ['KPHX', 'KDVT'], ['KSAN', 'KMYF'], // Repeated training circuits do not displace the main hub.
    ['CYYZ', 'KIAG'], // Published traffic remains comparable across a country border.
    ['WSSS', 'WSAP'], ['WSSS', 'WMSA'], // Changi's observed traffic beats neighboring role fallbacks.
    ['RJTT', 'RJTF'], // Airport-role fallback resolves equal-city/weather references.
    ['LFPG', 'LFOB'], ['EHAM', 'EBAW'], // Official European movements replace city-only ties.
    ['ZUTF', 'ZUUU'], // A substantial traffic difference still leads city proximity.
    ['KOMA', 'KOFF'], ['KOKC', 'KTIK'], // Unknown military activity cannot borrow a civilian-hub fallback.
    ['KELP', 'MMCS'], // An unmeasured large-airport label does not overwhelm observed traffic.
    ['KSBP', 'KSMX'], ['EDSB', 'LFST'], // Broad traffic bands must not erase a twofold difference.
    ['VTBS', 'VTBD'], ['SBGR', 'SBSP'], ['RKSI', 'RKSS'], // Operator counts resolve metropolitan hub comparisons.
  ] as const) {
    const data = zooms(collection([
      airport(secondary, [0, 0], 15000), airport(preferred, [0, 0], 0),
    ]));
    assert.equal(data[preferred], 3, `${preferred} should win local competition with ${secondary}`);
    assert.equal(data[secondary], 10);
  }
});

test('distant hubs cannot suppress a local winner and borders do not divide density cells', () => {
  const local = [airport('CYYZ', [-79.631, 43.677], 0, { country: 'CA' }),
    airport('KIAG', [-78.946, 43.107], 9829, { country: 'US' })];
  const before = zooms(collection(local));
  const after = zooms(collection([...local, airport('KLAX', [-118.408, 33.942], 12000)]));
  assert.equal(after.CYYZ, before.CYYZ, 'regional visibility is independent of distant higher priorities');
  assert.equal(after.KIAG, before.KIAG);
  assert.equal(after.CYYZ, 3);
  assert.ok(Number(after.KIAG) > 5, 'the same local hierarchy crosses the US/Canada border');
});

test('nested cells progressively reveal dense airports and handle polar and wrapped coordinates', () => {
  const features = Array.from({ length: 200 }, (_, i) => airport(`TEST${i}`, [-121.9 + i % 20 * .03, 37.1 + Math.floor(i / 20) * .03], 15000 - i));
  const data = airportDisplayData(collection(features));
  let previous = 0;
  for (let zoom = 3; zoom <= 10; zoom++) {
    const visible = data.features.filter(f => Number(f.properties.mapAirportMinZoom) <= zoom);
    assert.ok(visible.length >= previous); previous = visible.length;
    if (zoom < 10) {
      const cells = 8 * 2 ** zoom;
      const keys = visible.map(f => {
        const [lon, lat] = f.geometry.coordinates, sin = Math.sin(lat * Math.PI / 180);
        return `${Math.floor((lon + 180) / 360 * cells)},${Math.floor((.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * cells)}`;
      });
      assert.equal(new Set(keys).size, visible.length, 'at most one airport occupies each cell');
    }
  }
  assert.equal(previous, features.length);
  const edge = zooms(collection([airport('WEST', [-180, 0], 10000), airport('EAST', [180, 0], 5000),
    airport('NORTH', [0, 90], 5000), airport('SOUTH', [0, -90], 5000)]));
  assert.equal(edge.WEST, 3); assert.equal(edge.EAST, 10);
  assert.equal(edge.NORTH, 3); assert.equal(edge.SOUTH, 3);
});
