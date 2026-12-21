import assert from 'node:assert/strict';
import test from 'node:test';
import { isNotamFeedStatus } from '@zlayer/contracts';
import { assessInfoHealth, freshAt, INFO_FRESHNESS, type InfoHealthInput } from '../tools/info-server/health';
import { SourceDiagnostics, sourceFailureCode } from '../tools/info-server/diagnostics';
import { DurationStats, InfoMetrics } from '../tools/info-server/metrics';
import { HttpError } from '../tools/info-server/weather-resources';
import { WeatherSourceError } from '../tools/info-server/source-error';
import { notamSnapshot, NOTAM_NOW } from './fixtures/notams';

function healthy(): InfoHealthInput {
  const published = { ready: true, checkedAt: NOTAM_NOW };
  const forecast = { ...published, runTime: NOTAM_NOW - 3600_000, validThrough: NOTAM_NOW + 3600_000 };
  return { forecasts: { clouds: forecast, icing: forecast, winds: forecast },
    progs: { analysis: { ...published, validTimes: [NOTAM_NOW] }, forecast: { ...published, validTimes: [NOTAM_NOW + 3600_000] } },
    globalPressure: { ...published, runTime: NOTAM_NOW, validThrough: NOTAM_NOW + 72 * 3600_000 },
    progsCoverage: { ...published, analysisTime: NOTAM_NOW, validTimes: [NOTAM_NOW, NOTAM_NOW + 3600_000] },
    radar: { ...published, observedAt: NOTAM_NOW }, radarMotion: { ...published, newestObservedAt: NOTAM_NOW, unavailable: 0 },
    advisories: { gairmet: published, sigmet: published, cwa: published }, notams: notamSnapshot().feed,
    pireps: published, tfrs: { ...published, unresolvedRecords: 0 }, notamReconciliation: { state: 'current', error: null, nextAttemptAt: NOTAM_NOW + 86400_000 } };
}
test('fresh qualified TFR conflicts warn without hiding coverage gaps or acquisition failures', () => {
  const value = healthy();
  value.tfrs = { ready: true, checkedAt: NOTAM_NOW, unresolvedRecords: 1, error: 'incomplete-details', sourceConflictOnly: true };
  const result = assessInfoHealth(value, NOTAM_NOW);
  assert.equal(result.ready, true); assert.equal(result.sources.tfrs?.coverage, 'partial');
  assert.equal(result.sources.tfrs?.error, 'incomplete-details');
  assert.deepEqual(result.warnings, [{ product: 'tfrs', reason: 'incomplete-details', severity: 'warning' }]);
  for (const patch of [{ ready: false }, { checkedAt: NOTAM_NOW - INFO_FRESHNESS.tfrs },
    { error: 'refresh-failed' }, { sourceConflictOnly: false }]) {
    const failure = assessInfoHealth({ ...value, tfrs: { ...value.tfrs, ...patch } }, NOTAM_NOW);
    assert.equal(failure.ready, false); assert.equal(failure.problems[0]!.product, 'tfrs'); assert.deepEqual(failure.warnings, []);
  }
  delete value.tfrs.sourceConflictOnly;
  assert.equal(assessInfoHealth(value, NOTAM_NOW).ready, false, 'legacy status cannot claim qualified conflict evidence');
});
test('an unconfirmed national withdrawal blocks readiness even with a recent retained TFR index', () => {
  const value = healthy();
  for (const error of ['index-empty-unconfirmed', 'refresh-failed']) {
    const health = assessInfoHealth({ ...value, tfrs: { ...value.tfrs, error } }, NOTAM_NOW);
    assert.equal(health.ready, false);
    assert.equal(health.sources.tfrs?.coverage, 'unknown');
    assert.deepEqual(health.problems, [{ product: 'tfrs', reason: error, severity: 'error' }]);
  }
});
test('health distinguishes expected coverage gaps from source freshness and availability', () => {
  const value = healthy();
  value.radar.unavailable = ['TBWI', 'TFLL', 'TPIT', 'TSDF', 'TTPA', 'TTUL'];
  value.radarMotion.unavailable = 85;
  value.progsCoverage.unavailableTimes = [NOTAM_NOW + 168 * 3600_000];
  const status = assessInfoHealth(value, NOTAM_NOW);
  assert.equal(status.state, 'ready'); assert.equal(status.ready, true);
  for (const key of ['radar', 'radarMotion', 'progs.coverage']) assert.equal(status.sources[key]?.coverage, 'partial');
  value.forecasts.clouds = { ...value.forecasts.clouds!, checkedAt: NOTAM_NOW - INFO_FRESHNESS.gridCheck };
  value.radar.observedAt = NOTAM_NOW - INFO_FRESHNESS.radar;
  value.radarMotion.newestObservedAt = null;
  const stale = assessInfoHealth(value, NOTAM_NOW);
  assert.equal(stale.state, 'degraded'); assert.equal(stale.sources.radar?.available, true); assert.equal(stale.sources.radar?.fresh, false);
  assert.deepEqual(stale.problems.map(p => p.product), ['clouds', 'radar', 'radarMotion']);
  value.radar.ready = false;
  assert.equal(assessInfoHealth(value, NOTAM_NOW).state, 'unavailable');
  const missing = healthy(); delete missing.forecasts.winds;
  assert.equal(assessInfoHealth(missing, NOTAM_NOW).sources.winds?.available, false);
});
test('PIREP health describes complete source delivery, independently of PWA interpretation', () => {
  const value = healthy();
  const status = assessInfoHealth(value, NOTAM_NOW);
  assert.equal(status.ready, true); assert.equal(status.sources.pireps?.coverage, 'complete');
  assert.deepEqual(status.warnings, []);
  for (const patch of [{ error: 'invalid-source' }, { error: 'upstream-unavailable' },
    { ready: false }, { checkedAt: NOTAM_NOW - INFO_FRESHNESS.advisory }]) {
    assert.equal(assessInfoHealth({ ...value, pireps: { ...value.pireps, ...patch } }, NOTAM_NOW).ready, false);
  }
});
test('qualified source-duration anomalies warn without hiding stale, unavailable or contradictory advisory coverage', () => {
  const value = healthy();
  value.advisories.sigmet = { ...value.advisories.sigmet!, interpretation: { classification: { sourceDurationAnomalies: 2 } } };
  const result = assessInfoHealth(value, NOTAM_NOW);
  assert.equal(result.ready, true); assert.equal(result.sources['advisory.sigmet']?.coverage, 'complete');
  assert.deepEqual(result.warnings, [{ product: 'advisory.sigmet', reason: 'source-duration-anomaly', severity: 'warning' }]);
  for (const patch of [{ ready: false }, { checkedAt: NOTAM_NOW - INFO_FRESHNESS.advisory },
    { error: 'incomplete-advisories', unresolvedRecords: 1 }]) {
    assert.equal(assessInfoHealth({ ...value, advisories: { ...value.advisories, sigmet: { ...value.advisories.sigmet!, ...patch } } }, NOTAM_NOW).ready, false);
  }
});
test('coverage readiness separates unpublished forecast stops from missing images and expired horizons', () => {
  const value = healthy();
  value.progsCoverage.validTimes = [NOTAM_NOW - 3600_000];
  value.progsCoverage.analysisTime = NOTAM_NOW - 3600_000;
  value.progsCoverage.unavailableTimes = [NOTAM_NOW + 3600_000];
  const status = assessInfoHealth(value, NOTAM_NOW);
  assert.equal(status.ready, true, 'a current analysis image is enough when forecast images are unpublished');
  assert.equal(status.sources['progs.coverage']?.coverage, 'partial');
  const cases: [Partial<InfoHealthInput['progsCoverage']>, 'stale' | 'unavailable'][] = [
    [{ checkedAt: NOTAM_NOW - INFO_FRESHNESS.charts }, 'stale'],
    [{ analysisTime: NOTAM_NOW - INFO_FRESHNESS.analysis }, 'stale'],
    [{ analysisTime: NOTAM_NOW + 60_000 }, 'stale'],
    [{ analysisTime: undefined }, 'stale'],
    [{ unavailableTimes: [NOTAM_NOW - 1] }, 'stale'],
    [{ validTimes: [] }, 'unavailable'],
    [{ ready: false }, 'unavailable'],
  ];
  for (const [patch, reason] of cases) {
    const result = assessInfoHealth({ ...value, progsCoverage: { ...value.progsCoverage, ...patch } }, NOTAM_NOW);
    assert.equal(result.ready, false);
    assert.deepEqual(result.problems, [{ product: 'progs.coverage', reason, severity: 'error' }]);
  }
  value.progsCoverage.validTimes!.unshift(NOTAM_NOW - 7 * 3600_000);
  assert.equal(assessInfoHealth(value, NOTAM_NOW).ready, true, 'an older forecast stop cannot stand in for the explicit analysis time');
});
test('only fresh, usable G-AIRMETs with every gap proved to be a source crossing warn', () => {
  const value = healthy();
  const interpretation = { acceptedRecords: 219, sourceCrossings: 2, classification: {} };
  const partial = { ready: true, checkedAt: NOTAM_NOW, unresolvedRecords: 2, error: 'incomplete-advisories', interpretation };
  value.advisories.gairmet = partial;
  const result = assessInfoHealth(value, NOTAM_NOW);
  assert.equal(result.ready, true);
  assert.equal(result.sources['advisory.gairmet']?.coverage, 'partial');
  assert.equal(result.sources['advisory.gairmet']?.error, 'incomplete-advisories');
  assert.deepEqual(result.warnings, [{ product: 'advisory.gairmet', reason: 'incomplete-advisories', severity: 'warning' }]);
  for (const patch of [{ ready: false }, { checkedAt: NOTAM_NOW - INFO_FRESHNESS.advisory }, { checkedAt: NOTAM_NOW + 31_000 },
    { error: 'source-http-503' }, { error: 'processing-failed' }, { error: 'invalid-source' },
    { unresolvedRecords: 3 }, { interpretation: null }, { interpretation: { acceptedRecords: 219, classification: {} } },
    { interpretation: { ...interpretation, acceptedRecords: 0 } }]) {
    value.advisories.gairmet = { ...partial, ...patch };
    const failure = assessInfoHealth(value, NOTAM_NOW);
    assert.equal(failure.ready, false, JSON.stringify(patch));
    assert.equal(failure.problems[0]?.product, 'advisory.gairmet');
    assert.deepEqual(failure.warnings, []);
  }
  value.advisories.gairmet = partial;
  value.advisories.sigmet = value.advisories.cwa = partial;
  const mixed = assessInfoHealth(value, NOTAM_NOW);
  assert.deepEqual(mixed.problems.map(p => p.product), ['advisory.sigmet', 'advisory.cwa']);
  assert.deepEqual(mixed.warnings, result.warnings);
});
test('advisory coverage issues remain distinct from source availability and freshness', () => {
  const value = healthy();
  value.advisories.cwa = { ready: true, checkedAt: NOTAM_NOW, unresolvedRecords: 1, error: 'incomplete-advisories' };
  const status = assessInfoHealth(value, NOTAM_NOW);
  assert.equal(status.sources['advisory.cwa']?.available, true);
  assert.equal(status.sources['advisory.cwa']?.fresh, true);
  assert.equal(status.sources['advisory.cwa']?.coverage, 'partial');
  assert.ok(status.problems.some(p => p.product === 'advisory.cwa' && p.reason === 'incomplete-advisories'));
  assert.equal(status.sources.clouds?.fresh, true); assert.equal(status.sources.icing?.fresh, true);
});
test('fresh deltas and available weather cannot hide an overdue or failed full sync', () => {
  const value = healthy(); value.notams.fullSyncAt = NOTAM_NOW - INFO_FRESHNESS.fullSync;
  let status = assessInfoHealth(value, NOTAM_NOW);
  assert.equal(status.sources.notams?.fresh, true);
  assert.deepEqual(status.problems, [{ product: 'notams.reconciliation', reason: 'full-sync-overdue', severity: 'warning' }]);
  value.notamReconciliation!.error = 'source-http-502';
  status = assessInfoHealth(value, NOTAM_NOW);
  assert.equal(status.problems[0]?.reason, 'source-http-502');
  value.notams.enabled = false;
  assert.equal(assessInfoHealth(value, NOTAM_NOW).ready, true);
  assert.equal(freshAt(NOTAM_NOW + 1, NOTAM_NOW, 100, 0), false);
  assert.equal(freshAt(NaN, NOTAM_NOW, 100), false);
});
test('proved metadata-only NOTAM discrepancies are informational without masking operational or content failures', () => {
  const value = healthy();
  Object.assign(value.notams, { unresolvedRecords: 1, blockingRecords: 0, unscopedRecords: 0, recordCount: 1,
    continuity: 'incomplete', collectionContinuity: 'complete' });
  const notice = { product: 'notams', reason: 'association-metadata', severity: 'info', count: 1 };
  const status = assessInfoHealth(value, NOTAM_NOW);
  assert.equal(status.ready, true); assert.equal(status.state, 'ready'); assert.deepEqual(status.problems, []);
  assert.deepEqual(status.warnings, []); assert.deepEqual(status.notices, [notice]);
  assert.equal(status.sources.notams?.coverage, 'partial', 'original source uncertainty remains visible');
  for (const patch of [
    { checkedAt: NOTAM_NOW - INFO_FRESHNESS.notams }, { generation: null },
    { collectionContinuity: 'incomplete' as const }, { error: 'source-http-502' },
    { fullSyncAt: NOTAM_NOW - INFO_FRESHNESS.fullSync },
  ]) {
    const failure = assessInfoHealth({ ...value, notams: { ...value.notams, ...patch } }, NOTAM_NOW);
    assert.equal(failure.ready, false, JSON.stringify(patch)); assert.deepEqual(failure.notices, [notice]);
  }
  assert.equal(assessInfoHealth({ ...value, notamReconciliation: { state: 'failed', error: 'source-http-502', nextAttemptAt: NOTAM_NOW } }, NOTAM_NOW).ready, false);
  for (const blocking of [undefined, 1]) {
    const feed = { ...value.notams, state: 'degraded' as const, error: 'unresolved-records' };
    if (blocking === undefined) delete feed.blockingRecords; else feed.blockingRecords = blocking;
    const failure = assessInfoHealth({ ...value, notams: feed }, NOTAM_NOW);
    assert.equal(failure.ready, false); assert.deepEqual(failure.warnings, []); assert.deepEqual(failure.notices, []);
    assert.deepEqual(failure.problems, [{ product: 'notams', reason: 'unresolved-records', severity: 'error' }]);
  }
  const mixed = assessInfoHealth({ ...value, notams: { ...value.notams, state: 'degraded', error: 'unresolved-records',
    unresolvedRecords: 3, blockingRecords: 1, historicalIssues: 1 } }, NOTAM_NOW);
  assert.equal(mixed.ready, false); assert.deepEqual(mixed.notices, [notice]);
  assert.deepEqual(mixed.warnings, [{ product: 'notams', reason: 'historical-source-issues', severity: 'warning' }]);
  assert.deepEqual(mixed.problems, [{ product: 'notams', reason: 'unresolved-records', severity: 'error' }]);
});
test('historical metadata stays informational without suppressing other historical or operational failures', () => {
  const value = healthy();
  Object.assign(value.notams, { unresolvedRecords: 1, recordCount: 1, blockingRecords: 0, historicalIssues: 1,
    historicalMetadataIssues: 1, unscopedRecords: 0, continuity: 'incomplete', collectionContinuity: 'complete' });
  const notice = { product: 'notams', reason: 'association-metadata', severity: 'info', count: 1 };
  assert.ok(isNotamFeedStatus(value.notams));
  const result = assessInfoHealth(value, NOTAM_NOW);
  assert.equal(result.ready, true); assert.deepEqual(result.warnings, []); assert.deepEqual(result.notices, [notice]);
  for (const patch of [{ historicalMetadataIssues: -1 }, { historicalMetadataIssues: 2 },
    { historicalMetadataIssues: 0.5 }, { historicalIssues: undefined }])
    assert.equal(isNotamFeedStatus({ ...value.notams, ...patch }), false);
  for (const patch of [{ checkedAt: 0 }, { collectionContinuity: 'incomplete' }, { error: 'source-http-502' },
    { fullSyncAt: NOTAM_NOW - INFO_FRESHNESS.fullSync }]) {
    const status = assessInfoHealth({ ...value, notams: { ...value.notams, ...patch } } as InfoHealthInput, NOTAM_NOW);
    assert.equal(status.ready, false); assert.deepEqual(status.notices, [notice]);
  }
  const mixed = assessInfoHealth({ ...value, notams: { ...value.notams, recordCount: 3, unresolvedRecords: 3,
    historicalIssues: 2 } }, NOTAM_NOW);
  assert.deepEqual(mixed.warnings, [{ product: 'notams', reason: 'historical-source-issues', severity: 'warning' }]);
  assert.deepEqual(mixed.notices, [{ ...notice, count: 2 }]);
});

test('historical evidence remains a distinct warning and cannot hide collection or reconciliation failures', () => {
  const value = healthy();
  Object.assign(value.notams, { unresolvedRecords: 1, blockingRecords: 0, historicalIssues: 1, unscopedRecords: 0,
    recordCount: 1, continuity: 'incomplete', collectionContinuity: 'complete' });
  const warning = { product: 'notams', reason: 'historical-source-issues', severity: 'warning' };
  const status = assessInfoHealth(value, NOTAM_NOW);
  assert.equal(status.ready, true); assert.deepEqual(status.warnings, [warning]);
  for (const patch of [{ checkedAt: 0 }, { collectionContinuity: 'incomplete' }, { error: 'source-http-502' },
    { fullSyncAt: NOTAM_NOW - INFO_FRESHNESS.fullSync }]) {
    const failure = assessInfoHealth({ ...value, notams: { ...value.notams, ...patch } } as InfoHealthInput, NOTAM_NOW);
    assert.equal(failure.ready, false); assert.deepEqual(failure.warnings, [warning]);
  }
});
test('source diagnostics bound identities and log only transitions and recovery', () => {
  let now = 1000; const logs: string[] = [], diagnostics = new SourceDiagnostics(2, () => now, line => logs.push(line));
  diagnostics.failed('KAAA', 'stale-source'); now++;
  diagnostics.failed('KAAA', 'stale-source'); diagnostics.failed('KBBB', 'invalid-source');
  diagnostics.failed('KCCC', 'processing-failed');
  assert.equal(logs.length, 2); assert.equal(diagnostics.status.sources.KAAA?.since, 1000);
  assert.equal(diagnostics.status.sources.KAAA?.count, 2); assert.equal(Object.keys(diagnostics.status.sources).length, 2);
  diagnostics.failed('KAAA', 'upstream-unavailable'); diagnostics.recovered('KAAA'); diagnostics.recovered('KAAA');
  assert.equal(logs.length, 4); diagnostics.retain(new Set(['KAAA'])); assert.deepEqual(diagnostics.status.counts, {});
  assert.equal(sourceFailureCode(new WeatherSourceError('old', 'stale-source')), 'stale-source');
  assert.equal(sourceFailureCode(new HttpError(503, 'backoff')), 'upstream-backoff');
  assert.equal(sourceFailureCode(new HttpError(507, 'full')), 'storage-unavailable');
});
test('bounded duration metrics retain failures, active work and approximate percentile limits', async () => {
  let now = 0; const stats = new DurationStats(() => now);
  const first = stats.start(); now = 7; first(); first(true);
  const second = stats.start(); now = 107; second(true);
  const active = stats.start();
  assert.deepEqual(stats.status, { count: 2, failed: 1, active: 1, lastMs: 100, maxMs: 100, meanMs: 53.5, p50Ms: 10, p95Ms: 100, p99Ms: 100 });
  active();
  const metrics = new InfoMetrics();
  try {
    await assert.rejects(metrics.measure('forecast.clouds', async () => { throw new Error('fixture'); }), /fixture/);
    assert.throws(() => metrics.measureSync('notams.merge', () => { throw new Error('fixture'); }), /fixture/);
    assert.equal(metrics.status.operations['forecast.clouds']!.failed, 1);
    assert.equal(metrics.status.operations['notams.merge']!.active, 0);
    metrics.request('weather')({ writableFinished: false, statusCode: 200 });
    metrics.request('weather')({ writableFinished: true, statusCode: 503 });
    const requests = metrics.status.requests.weather!;
    assert.equal(requests.failed, 2);
    assert.equal(requests.incomplete, 1);
    assert.equal(requests.serverErrors, 1);
    assert.equal(requests.misses, 0, 'a request without a cache lookup is not a miss');
    assert.ok(metrics.status.memory.peakRssBytes >= metrics.status.memory.rssBytes * 0.9);
  } finally { metrics.close(); }
});


test('health identifies analysis validity separately from a recent successful poll', () => {
  const value = healthy();
  value.progs.analysis = { ready: true, checkedAt: NOTAM_NOW, validTimes: [NOTAM_NOW - INFO_FRESHNESS.analysis] };
  const status = assessInfoHealth(value, NOTAM_NOW), source = status.sources['progs.analysis']!;
  assert.equal(source.fresh, false); assert.equal(source.checkedAt, NOTAM_NOW);
  assert.deepEqual(source.freshness?.filter(check => !check.fresh), [
    { clock: 'analysis-valid', timestamp: NOTAM_NOW - INFO_FRESHNESS.analysis, maxAgeMs: INFO_FRESHNESS.analysis, fresh: false },
  ]);
  assert.equal(source.freshness?.find(check => check.clock === 'source-check')?.fresh, true);
});
