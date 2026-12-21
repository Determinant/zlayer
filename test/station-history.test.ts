import assert from 'node:assert/strict';
import test from 'node:test';
import { isStationHistory, matchesReportStation, type ForecastEdition, type Observation } from '@zlayer/contracts';
import { availableForecasts, forecastType, nearestObservation, windFrom } from '../src/layers/metar-taf/history/data';

const now = Date.parse('2026-12-21T15:18:00Z');
function forecast(minutes: number, receiveDelay: number, duration = 60): ForecastEdition {
  const issued = now + minutes * 60_000;
  return { receivedAt: issued + receiveDelay * 60_000, report: { icaoId: 'KMMH', issueTime: new Date(issued).toISOString(),
    validTimeFrom: issued / 1000, validTimeTo: issued / 1000 + duration * 60, fcsts: [], rawTAF: 'TAF KMMH' } };
}
test('forecast comparison uses issue, time of receipt and validity with no hindsight', () => {
  const first = forecast(-50, 1), expired = forecast(-45, 1, 45), amendment = forecast(-15, 3);
  const delayed = forecast(-5, 10), future = forecast(5, -10);
  assert.deepEqual(availableForecasts([first, expired, amendment, delayed, future], now), [amendment, first]);
  const data = { schemaVersion: 1, station: 'KMMH', asOf: now, metarCoverage: [], tafCoverage: [],
    observations: [], forecasts: [first, amendment] };
  assert.ok(isStationHistory(data));
  assert.equal(isStationHistory({ ...data, station: 'KSFO' }), false);
  assert.equal(isStationHistory({ ...data, forecasts: [amendment, first] }), false);
  assert.equal(isStationHistory({ ...data, forecasts: [delayed] }), false);
  assert.equal(isStationHistory({ ...data, tafCoverage: [{ start: now, end: now + 1 }] }), false);
});
test('revision type survives XML-only flags without mistaking AMD NOT SKED for an amendment', () => {
  const item = forecast(-45, 2);
  item.report.rawTAF = 'TAF KMMH 211430Z 2115/2212 VRB04KT P6SM SKC AMD NOT SKED';
  assert.equal(forecastType(item), 'TAF');
  item.report.revisionType = 'COR';
  assert.equal(forecastType(item), 'COR');
  delete item.report.revisionType;
  item.report.rawTAF = 'TAF AMD KMMH 211430Z 2115/2212 VRB04KT P6SM SKC';
  assert.equal(forecastType(item), 'AMD');
});

test('scrubbing chooses the latest correction at the nearest real time and keeps calm and variable winds distinct', () => {
  const rows = [0, 30, 30, 85].map(observedAt => ({ observedAt } as Observation));
  assert.equal(nearestObservation(rows, 32), 2);
  assert.equal(nearestObservation(rows, 55), 2);
  assert.equal(nearestObservation(rows, 100), 3);
  assert.equal(windFrom({ direction: 0, speedKt: 0 } as Observation), 'Calm');
  assert.equal(windFrom({ direction: 'VRB', speedKt: 4 } as Observation), 'VRB');
  assert.equal(windFrom({ direction: 360, speedKt: 9 } as Observation), '360°T');
});

test('historical comparison can use AWC database time without inferring receipt from issuance', () => {
  const imported = forecast(-20, 40);
  assert.deepEqual(availableForecasts([imported], now), []);
  imported.report.dbPopTime = new Date(now + 1).toISOString();
  assert.deepEqual(availableForecasts([imported], now), []);
  imported.report.dbPopTime = new Date(now - 30_000).toISOString();
  assert.deepEqual(availableForecasts([imported], now), [imported]);
  const value = { schemaVersion: 1, station: 'KMMH', asOf: now, metarCoverage: [], tafCoverage: [],
    observations: [], forecasts: [], backfill: { metar: { status: 'ready', checkedAt: now } }, filling: ['taf'] };
  assert.ok(isStationHistory(value));
  assert.ok(!isStationHistory({ ...value, filling: ['other'] }));
  assert.ok(!isStationHistory({ ...value, backfill: { taf: { status: 'ready', checkedAt: now + 1 } } }));
});

test('archive guards check the coded station, wind units and product metadata', () => {
  assert.ok(matchesReportStation('taf', 'TAF COR KMMH 211448Z', 'KMMH'));
  assert.ok(matchesReportStation('metar', 'SPECI KMMH 211448Z COR', 'KMMH'));
  assert.ok(!matchesReportStation('metar', 'METAR KSFO 211448Z NSC', 'NSC'));
  const item = forecast(-25, 1);
  const history = { schemaVersion: 1, station: 'KMMH', asOf: now, metarCoverage: [], tafCoverage: [],
    observations: [], forecasts: [item] };
  assert.ok(isStationHistory(history));
  const withReport = (fields: object) => ({ ...history, forecasts: [{ ...item, report: { ...item.report, ...fields } }] });
  assert.ok(!isStationHistory(withReport({ rawTAF: 'TAF KPAO 211430Z KMMH' })));
  const group = { timeFrom: now / 1000, timeTo: now / 1000 + 60, clouds: [] };
  for (const bad of [{ wdir: 721 }, { wdir: 'NNE' }, { wgst: -1 }, { wspd: '4' }]) {
    assert.ok(!isStationHistory(withReport({ fcsts: [{ ...group, ...bad }] })));
  }
  assert.ok(isStationHistory(withReport({ rawTAF: 'TAF AMD KMMH 211430Z', fcsts: [{ ...group, wdir: 'VRB', wspd: 3 }] })));
  assert.ok(!isStationHistory({ ...history, filling: ['metar', 'metar'] }));
});
