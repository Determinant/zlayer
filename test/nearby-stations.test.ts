import assert from 'node:assert/strict';
import test from 'node:test';
import type { AirportStation, MetarFeature, TafReport } from '@zlayer/contracts';
import { hasCurrentReport, nearbyStations, stationReportLabel } from '../src/layers/metar-taf/nearby-stations';

const station = (id: string, lon: number, lat: number, flags = { metar: true, taf: true }): AirportStation =>
  ({ id, name: id, country: 'US', coordinates: [lon, lat], ...flags });
const pao: [number, number] = [-122.115, 37.461];
const references = [station('KOAK', -122.233, 37.718), station('KSJC', -121.924, 37.359),
  station('KNUQ', -122.049, 37.416, { metar: true, taf: false }), station('KSFO', -122.366, 37.620), station('KHAF', -122.500, 37.514),
  station('KLVK', -121.815, 37.693), station('KPAO', ...pao, { metar: true, taf: false })];

for (const product of ['METAR', 'TAF'] as const) {
  test(`${product} includes the 50 NM boundary, excludes outside stations and breaks equal-distance ties by ID`, () => {
    const latitude = (nm: number) => nm / 3440.065 * 180 / Math.PI;
    const stations = [station('KZZZ', 0, latitude(50)), station('KOUT', 0, latitude(50.0001)),
      station('KAAA', 0, latitude(50)), station('KNEA', 0, latitude(49.9999))];
    for (const input of [stations, [...stations].reverse()]) {
      assert.deepEqual(nearbyStations([0, 0], input, product).map(s => s.stationId), ['KNEA', 'KAAA', 'KZZZ']);
    }
  });
  test(`${product} KPAO choices are the closest five service references, independent of input order`, () => {
    const expected = product === 'METAR' ? ['KPAO', 'KNUQ', 'KSJC', 'KSFO', 'KOAK'] : ['KSJC', 'KSFO', 'KOAK', 'KHAF', 'KLVK'];
    for (const input of [references, [...references].reverse()]) {
      const choices = nearbyStations(pao, input, product, 'KPAO');
      assert.deepEqual(choices.map(s => s.stationId), expected);
      assert.ok(choices.every((s, i) => i === 0 || s.distanceNm >= choices[i - 1]!.distanceNm));
    }
  });
  test(`${product} handles dateline/world copies, polar and invalid airport locations`, () => {
    const input = [station('PADK', -179.9, 51)];
    assert.equal(nearbyStations([179.8, 51], input, product)[0]?.stationId, 'PADK');
    assert.deepEqual(nearbyStations([539.8, 51], input, product).map(s => s.stationId), ['PADK']);
    assert.equal(nearbyStations([0, 89.9], [station('NORT', 180, 89.9)], product).length, 1);
    assert.deepEqual(nearbyStations([NaN, 37], input, product), []);
    assert.deepEqual(nearbyStations([0, 91], input, product), []);
  });
}

test('report freshness remains a display concern, including NIL/cancelled reports and clock rollback', () => {
  const now = Date.parse('2026-12-15T18:00:00Z');
  const metar: MetarFeature = { type: 'Feature', geometry: { type: 'Point', coordinates: pao },
    properties: { id: 'KPAO', obsTime: now / 1000, rawOb: 'METAR KPAO TEST' } };
  assert.equal(hasCurrentReport(metar, now), true);
  assert.equal(hasCurrentReport(metar, now - 1), false);
  assert.equal(hasCurrentReport(metar, now + 2 * 3600_000), true);
  assert.equal(hasCurrentReport(metar, now + 2 * 3600_000 + 1), false);
  assert.equal(hasCurrentReport({ ...metar, properties: { ...metar.properties, rawOb: 'METAR KPAO NIL' } }, now), false);
  const taf: TafReport = { icaoId: 'KNUQ', issueTime: new Date(now).toISOString(), validTimeFrom: now / 1000,
    validTimeTo: now / 1000 + 86400, rawTAF: 'TAF KNUQ TEST', fcsts: [] };
  assert.equal(hasCurrentReport({ ...taf, type: 'TAF', properties: {} } as TafReport, now), true);
  assert.equal(hasCurrentReport(taf, now + 86400_000), false);
  for (const rawTAF of ['TAF KNUQ NIL', 'TAF KNUQ CNL']) assert.equal(hasCurrentReport({ ...taf, rawTAF }, now), false);
  assert.equal(stationReportLabel({ ...taf, rawTAF: 'TAF KNUQ CNL' }, now), ' · Cancelled');
  assert.equal(stationReportLabel({ ...taf, rawTAF: 'TAF KNUQ NIL' }, now), ' · NIL');
  assert.equal(stationReportLabel(taf, now + 86400_000), ' · Expired');
  assert.equal(stationReportLabel(metar, now + 3 * 3600_000), ' · Stale');
  assert.equal(stationReportLabel(undefined, now), '');
  assert.equal(stationReportLabel(taf, now), '');
  assert.equal(hasCurrentReport(undefined, now), false);
});
