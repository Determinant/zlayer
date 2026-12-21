import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAirportStations, AIRPORT_STATIONS_REFRESH_MS, isGlobalPressureCatalog, isGlobalPressureArtifact, GLOBAL_PRESSURE_PROCESSING, isRecord, isSurfaceCatalog, isSurfaceArtifact, isProgsCoverageCatalog, isRadarCatalog,
  isPirepSourceSnapshot, isRadarContours, isRadarMotionCatalog, isRadarMotionSnapshot, isAwcAdvisorySnapshot,
  isNotamFeedStatus, isNotamAirportSnapshot, isNotamNavaidSnapshot, isNotamRegionSnapshot, isMetarFeatureCollection, isTafReport, isStationHistory, STATION_HISTORY_BYTES, decodeTfrSnapshot, isTfrSnapshot, TFR_STALE_MS, RADAR_MAX_AGE } from '@zlayer/contracts';
import { isNativeCatalog, decodeNativeCatalog, isPublishedNativeCatalog } from '../src/layers/weather-awc/grids/native-catalog';
import { windBlockGroups, windBlockKey, windBlockPath, windBlockGeometry, decodeWindBlock } from '../src/layers/weather-awc/grids/wind-blocks';
import { forecastPath, gridKey } from '../src/layers/weather-awc/grids/identity';
import { terrainKey, terrainPath } from '../src/layers/weather-awc/grids/model-terrain';
import { INFO_FRESHNESS, freshAt, notamHealthCounts } from './info-server/health';
import { tfrSourceConflictsOnly } from '../src/layers/notams/tfr-time';

const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export type RetainedInfoFailures = {
  /** Reviewed upstream boundaries only; fresh acquisition and all other checks remain required. */
  gairmetGeometry?: { issues: { id: string; sourceFeatureSha256: string }[] };
  staleAnalysisAt?: number;
  missingAnalysis?: { analysisTime: number; analysisCheckedAt: number; coverageCheckedAt: number };
  reconciliation?: { fullSyncAt: number; attemptedAt: number; at: number; code: 'parse-failed' | 'parse-timeout' };
  mrmsGap?: { observedAt: number; source: string; sourceHash: string; artifactSha256: string };
};

/** Readiness includes saved artifacts and the optional NOTAM feed, not just liveness. */
export async function checkInfoApi(origin: string, notams: 'disabled' | 'staging' | 'production' = 'disabled',
  options: { allowOverdueFullSync?: boolean; maxUnresolvedNotams?: number; retainedFailures?: RetainedInfoFailures } = {}) {
  const warnings: string[] = [];
  const notices: string[] = [];
  const retained = options.retainedFailures;
  if (retained !== undefined) {
    assert.ok(isRecord(retained) && Object.keys(retained).every(key => ['staleAnalysisAt', 'missingAnalysis', 'reconciliation', 'gairmetGeometry', 'mrmsGap'].includes(key)), 'Invalid retained failures');
    const geometry = retained.gairmetGeometry;
    assert.ok(geometry === undefined || isRecord(geometry) && Object.keys(geometry).join(',') === 'issues' &&
      Array.isArray(geometry.issues) && geometry.issues.length > 0 && geometry.issues.length <= 5 &&
      geometry.issues.every(issue => isRecord(issue) && Object.keys(issue).sort().join(',') === 'id,sourceFeatureSha256' &&
        typeof issue.id === 'string' && /^gairmet:issue:[a-f0-9]{1,16}$/.test(issue.id) &&
        typeof issue.sourceFeatureSha256 === 'string' && /^[a-f0-9]{64}$/.test(issue.sourceFeatureSha256)) &&
      new Set(geometry.issues.map(issue => issue.id)).size === geometry.issues.length, 'Invalid G-AIRMET geometry baseline');
    const past = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= Date.now();
    const mrms = retained.mrmsGap;
    if (mrms !== undefined) {
      assert.ok(isRecord(mrms) && Object.keys(mrms).sort().join(',') === 'artifactSha256,observedAt,source,sourceHash' &&
        past(mrms.observedAt) && mrms.observedAt % 1000 === 0 &&
        [mrms.sourceHash, mrms.artifactSha256].every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)), 'Invalid MRMS gap baseline');
      const stamp = new Date(mrms.observedAt).toISOString().replace(/[-:]/g, ''), day = stamp.slice(0, 8);
      assert.equal(mrms.source, `https://noaa-mrms-pds.s3.amazonaws.com/CONUS/MergedReflectivityQCComposite_00.50/${day}/MRMS_MergedReflectivityQCComposite_00.50_${day}-${stamp.slice(9, 15)}.grib2.gz`, 'Invalid MRMS source identity');
    }
    assert.ok(retained.staleAnalysisAt === undefined || past(retained.staleAnalysisAt), 'Invalid retained analysis time');
    const missing = retained.missingAnalysis;
    assert.ok(missing === undefined || isRecord(missing) && Object.keys(missing).sort().join(',') === 'analysisCheckedAt,analysisTime,coverageCheckedAt' &&
      past(missing.analysisTime) && past(missing.analysisCheckedAt) && past(missing.coverageCheckedAt), 'Invalid missing-analysis baseline');
    const failure = retained.reconciliation;
    assert.ok(failure === undefined || isRecord(failure) &&
      Object.keys(failure).sort().join(',') === 'at,attemptedAt,code,fullSyncAt' &&
      past(failure.fullSyncAt) && past(failure.attemptedAt) && past(failure.at) &&
      failure.fullSyncAt < failure.attemptedAt && failure.attemptedAt <= failure.at &&
      ['parse-failed', 'parse-timeout'].includes(failure.code), 'Invalid retained reconciliation failure');
  }
  const maxIssues = options.maxUnresolvedNotams ?? 0;
  assert.ok(Number.isInteger(maxIssues) && maxIssues >= 0 && maxIssues <= 150000, 'Invalid source-issue allowance');
  function checkFeed(feed: import('@zlayer/contracts').NotamFeedStatus) {
    assert.equal(feed.environment, notams);
    assert.equal(feed.collectionContinuity ?? feed.continuity, 'complete');
    const issues = feed.unresolvedRecords ?? 0;
    const blocking = feed.blockingRecords ?? issues;
    assert.ok(blocking <= maxIssues, 'Unexpected unresolved NOTAM source records affecting content or queries');
    assert.equal(feed.state, blocking ? 'degraded' : 'ready');
    assert.equal(feed.error, blocking ? 'unresolved-records' : null);
    fresh(feed.checkedAt!, INFO_FRESHNESS.notams, 'NOTAM source check', 0);
  }
  let reads = 0;
  function fresh(time: number, maxAge: number, name: string, futureTolerance = 30_000) {
    const now = Date.now();
    assert.ok(freshAt(time, now, maxAge, futureTolerance), `${name}: stale or future timestamp`);
  }
  function analysisFresh(time: number, name: string) {
    if ((time === retained?.staleAnalysisAt || time === retained?.missingAnalysis?.analysisTime) && !freshAt(time, Date.now(), INFO_FRESHNESS.analysis, 0)) {
      warnings.push(`${name}:retained-stale-analysis:${time}`);
    } else fresh(time, INFO_FRESHNESS.analysis, name, 0);
  }
  async function read(resource: string, status = 200) {
    const path = '/info-server' + resource;
    const response = await fetch(new URL(path, origin), { redirect: 'error', signal: AbortSignal.timeout(30_000), cache: 'no-store' });
    assert.equal(response.status, status, `${path}: HTTP ${response.status}`);
    assert.equal(response.headers.get('cache-control'), 'no-store', `${path}: cache policy`);
    const chunks: Buffer[] = []; let size = 0;
    if (response.body) for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length; assert.ok(size <= 16 * 1024 * 1024, `${path}: response exceeds its bound`); chunks.push(Buffer.from(chunk));
    }
    const body = Buffer.concat(chunks), digest = response.headers.get('x-weather-sha256');
    if (digest) assert.equal(sha256(body), digest, `${path}: checksum`);
    reads++;
    return { response, body, json: (): unknown => JSON.parse(body.toString()) };
  }
  async function file(root: string, file: { path: string; byteLength: number; sha256: string }) {
    const saved = await read(root + file.path);
    assert.equal(saved.body.length, file.byteLength, `${file.path}: byte length`);
    assert.equal(sha256(saved.body), file.sha256, `${file.path}: catalog checksum`);
    return saved;
  }
  const health = (await read('/healthz')).json();
  assert.ok(isRecord(health) && health.ok === true && isRecord(health.forecasts) && isRecord(health.progs));
  const stations = (await read('/api/weather/airport-stations.json')).json();
  assert.ok(isAirportStations(stations) && stations.stations.length > 0, 'Invalid airport station catalog');
  fresh(stations.checkedAt, AIRPORT_STATIONS_REFRESH_MS, 'Airport station source check');
  assert.ok(stations.publishedAt <= Date.now() + 60_000, 'Future airport station publication');
  for (const group of [health.forecasts, health.progs, { coverage: health.progsCoverage, pressure: health.globalPressure, radar: health.radar, motion: health.radarMotion }]) {
    for (const [name, state] of Object.entries(group)) assert.ok(isRecord(state) && state.ready === true, `${name}: not ready`);
  }
  assert.ok(isRecord(health.readiness) && isRecord(health.readiness.sources), 'Weather readiness status missing');
  const retainedMrms = retained?.mrmsGap && isRecord(health.radar) &&
    health.radar.observedAt === retained.mrmsGap.observedAt && health.radar.error === 'Error: No current MRMS composite' &&
    isRecord(health.readiness.sources.radar) && health.readiness.sources.radar.fresh === false;
  const missingAnalysis = (name: string): number | undefined => {
    const missing = retained?.missingAnalysis;
    if (!missing || !['progs.analysis', 'progs.coverage'].includes(name)) return undefined;
    const status = name === 'progs.analysis' ? (health.progs as Record<string, unknown>).analysis : health.progsCoverage;
    if (!isRecord(status) || status.error !== 'AWC catalog has no surface analysis') return undefined;
    const actual = name === 'progs.analysis' && Array.isArray(status.validTimes) ? status.validTimes[0] : status.analysisTime;
    const expected = name === 'progs.analysis' ? missing.analysisCheckedAt : missing.coverageCheckedAt;
    if (actual === missing.analysisTime && status.checkedAt === expected && status.ready === true) return expected;
    return undefined;
  };
  for (const name of ['clouds', 'icing', 'winds', 'progs.analysis', 'progs.forecast', 'progs.coverage', 'progs.global-pressure', 'radar', 'radarMotion',
    'advisory.gairmet', 'advisory.sigmet', 'advisory.cwa', 'pireps', 'metar', 'taf']) {
    const state: unknown = health.readiness.sources[name];
    assert.ok(isRecord(state), `${name}: readiness status missing`);
    assert.equal(state.available, true, `${name}: unavailable`);
    if (name === 'radar' && retainedMrms) {
      fresh(state.checkedAt as number, RADAR_MAX_AGE, 'Radar source check', 0);
      fresh(retained!.mrmsGap!.observedAt, 2 * 3600_000, 'Retained MRMS observation', 0);
      assert.ok(state.error === null || state.error === 'Error: No current MRMS composite', 'MRMS source failure changed');
      continue;
    }
    const analysisTime = name === 'progs.analysis' && isRecord(health.progs.analysis) && Array.isArray(health.progs.analysis.validTimes)
      ? health.progs.analysis.validTimes[0] : name === 'progs.coverage' && isRecord(health.progsCoverage) ? health.progsCoverage.analysisTime : undefined;
    if (missingAnalysis(name) !== undefined) {
      assert.equal(state.checkedAt, missingAnalysis(name));
      assert.equal(state.error, 'AWC catalog has no surface analysis');
      warnings.push(`${name}:retained-missing-analysis:${retained!.missingAnalysis!.analysisTime}`);
      continue;
    }
    if (state.fresh !== true && retained?.staleAnalysisAt !== undefined && analysisTime === retained.staleAnalysisAt) {
      fresh(state.checkedAt as number, INFO_FRESHNESS.charts, `${name} source check`, 0);
    } else assert.equal(state.fresh, true, `${name}: stale or future source`);
    if (!(name === 'advisory.gairmet' && retained?.gairmetGeometry && state.error === 'incomplete-advisories'))
      assert.equal(state.error, null, `${name}: source refresh failed`);
  }
  for (const product of ['clouds', 'icing', 'winds'] as const) {
    const saved = await read(`/api/weather/grids/${product}.json`), wire = saved.json();
    assert.ok(isPublishedNativeCatalog(saved.response.headers.get('x-weather-catalog')), `${product}: unpublished catalog`);
    assert.ok(isNativeCatalog(wire) && wire.product === product, `${product}: invalid catalog`);
    const catalog = decodeNativeCatalog(wire);
    fresh(catalog.checkedAt, INFO_FRESHNESS.gridCheck, `${product} source check`);
    fresh(catalog.runTime, INFO_FRESHNESS.modelRun, `${product} model run`, 0);
    const frame = catalog.frames.find(f => f.validTime >= Date.now());
    assert.ok(frame, `${product}: forecast horizon has expired`);
    const identity = sha256(gridKey(catalog, frame));
    const artifact = await read('/api/weather/grids/' + forecastPath(catalog, frame, identity));
    assert.equal(artifact.response.headers.get('x-weather-artifact'), identity);
    assert.ok(artifact.body.length > 0 && artifact.response.headers.has('x-weather-sha256'));
    if (product === 'winds') {
      const identity = sha256(terrainKey(catalog, catalog.frames[0]!));
      const terrain = await read('/api/weather/grids/' + terrainPath(catalog, identity));
      assert.equal(terrain.response.headers.get('x-weather-artifact'), identity);
      if (catalog.windBlocks) {
        const group = windBlockGroups(catalog).find(group => !group.terrain && group.frames.some(frame => frame.validTime >= Date.now() && frame.pressureHpa === 800));
        assert.ok(group, 'Regional wind forecast horizon has expired');
        const identity = sha256(windBlockKey(catalog, group)), tile = 45; // Central CONUS.
        const block = await read(`/api/weather/grids/${windBlockPath(catalog, group, identity)}/${tile}.gz`);
        assert.equal(block.response.headers.get('x-weather-artifact'), `${identity}/${tile}`);
        assert.match(block.response.headers.get('x-weather-sha256') ?? '', /^[a-f0-9]{64}$/);
        await decodeWindBlock(Uint8Array.from(block.body).buffer, windBlockGeometry(catalog.grid, tile), catalog.fields, group.frames.length, false);
      }
    }
  }
  for (const product of ['analysis', 'forecast'] as const) {
    const catalog = (await read(`/api/weather/progs/${product}.json`)).json();
    assert.ok(isSurfaceCatalog(catalog) && catalog.product === product);
    const retainedCheck = missingAnalysis(`progs.${product}`);
    if (retainedCheck !== undefined) assert.equal(catalog.checkedAt, retainedCheck);
    else fresh(catalog.checkedAt, INFO_FRESHNESS.charts, `${product} source check`);
    if (product === 'analysis') analysisFresh(catalog.frames[0]!.validTime, 'Surface analysis');
    else assert.ok(catalog.frames.some(frame => frame.validTime >= Date.now()), 'Surface forecast horizon has expired');
    for (const reference of catalog.frames) assert.ok(isSurfaceArtifact((await file('/api/weather/progs/', reference)).json()));
  }
  const pressureResponse = await read('/api/weather/progs/global-pressure.json'), pressure = pressureResponse.json();
  assert.equal(pressureResponse.response.headers.get('x-weather-catalog'), GLOBAL_PRESSURE_PROCESSING);
  assert.ok(isGlobalPressureCatalog(pressure), 'Invalid global pressure catalog');
  fresh(pressure.checkedAt, INFO_FRESHNESS.charts, 'Global pressure source check');
  fresh(pressure.runTime, INFO_FRESHNESS.globalPressureRun, 'Global pressure model run', 0);
  assert.ok(pressure.frames.at(-1)!.validTime >= Date.now(), 'Global pressure forecast horizon expired');
  // Qualify every native lead: publication promises all 25 immutable artifacts.
  for (const reference of pressure.frames) {
    const artifact = (await file('/api/weather/progs/global-pressure/', reference)).json();
    assert.ok(isGlobalPressureArtifact(artifact), 'Invalid global pressure artifact');
    assert.equal(artifact.runTime, pressure.runTime); assert.equal(artifact.validTime, reference.validTime);
    assert.equal(artifact.leadHours, reference.leadHours); assert.equal(artifact.source.sha256, reference.sourceHash);
  }
  const coverage = (await read('/api/weather/progs/coverage.json')).json(); assert.ok(isProgsCoverageCatalog(coverage));
  const retainedCoverageCheck = missingAnalysis('progs.coverage');
  if (retainedCoverageCheck !== undefined) assert.equal(coverage.checkedAt, retainedCoverageCheck);
  else fresh(coverage.checkedAt, INFO_FRESHNESS.charts, 'Coverage source check');
  analysisFresh(coverage.frames.find(frame => frame.validTime === frame.chartReferenceTime)!.validTime, 'Coverage analysis');
  assert.ok(coverage.frames.some(frame => frame.validTime >= Date.now()), 'Coverage forecast horizon has expired');
  const image = coverage.frames.find(frame => frame.file)?.file; assert.ok(image, 'No available coverage image');
  const png = await file('/api/weather/progs/', image); assert.equal(png.body.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const radar = (await read('/api/weather/radar/latest.json')).json(); assert.ok(isRadarCatalog(radar));
  fresh(radar.checkedAt, RADAR_MAX_AGE, 'Radar source check');
  const national = radar.files.find(f => f.site === 'CONUS'); assert.ok(national, 'National radar is missing');
  if (retainedMrms) {
    const { observedAt, source, sourceHash, artifactSha256 } = retained!.mrmsGap!;
    assert.deepEqual({ observedAt: national.observedAt, source: national.source, sourceHash: national.sourceHash,
      artifactSha256: national.sha256 }, { observedAt, source, sourceHash, artifactSha256 }, 'Retained MRMS artifact changed');
    warnings.push(`radar:retained-mrms-gap:${observedAt}`);
  } else fresh(national.observedAt, RADAR_MAX_AGE, 'National radar observation', 0);
  assert.ok(isRadarContours((await file('/api/weather/radar/', national)).json()));
  const motion = (await read('/api/weather/radar/motion/latest.json')).json(); assert.ok(isRadarMotionCatalog(motion));
  fresh(motion.checkedAt, RADAR_MAX_AGE, 'Storm motion source check');
  const latestMotion = motion.files.at(-1); assert.ok(latestMotion, 'Current storm motion snapshot is missing');
  fresh(latestMotion.availableAt, RADAR_MAX_AGE, 'Storm motion collection', 0);
  const tracks = (await file('/api/weather/radar/', latestMotion)).json(); assert.ok(isRadarMotionSnapshot(tracks));
  assert.ok(tracks.scans.some(scan => scan.observedAt <= Date.now() && Date.now() - scan.observedAt < RADAR_MAX_AGE), 'No current storm motion observations');
  for (const product of ['gairmet', 'sigmet', 'cwa']) {
    const state: unknown = isRecord(health.advisories) ? health.advisories[product] : undefined;
    const endpoint: string = product === 'gairmet' && isRecord(state) && state.endpoint === '/api/weather/advisories/gairmet-v3.json' ? 'gairmet-v3' : product;
    const snapshot = (await read(`/api/weather/advisories/${endpoint}.json`)).json();
    assert.ok(isAwcAdvisorySnapshot(snapshot) && snapshot.product === product, `${product}: invalid advisory snapshot`);
    if (product === 'gairmet' && retained?.gairmetGeometry && snapshot.issues?.length) {
      const reviewed = new Map(retained.gairmetGeometry.issues.map(issue => [issue.id, issue.sourceFeatureSha256]));
      assert.ok(snapshot.issues.every(issue => issue.reason === 'invalid-geometry' && issue.sourceFeatureTruncated !== true &&
        reviewed.get(issue.id) === sha256(issue.sourceFeature)), 'G-AIRMET geometry issues changed from the reviewed baseline');
      warnings.push(`retained-gairmet-geometry:${snapshot.issues.length}`);
    } else assert.equal(snapshot.issues?.length ?? 0, 0, `${product}: incomplete advisory coverage`);
    fresh(snapshot.checkedAt, INFO_FRESHNESS.advisory, `${product} source check`);
  }
  const pireps = (await read('/api/weather/pireps.json')).json();
  assert.ok(isPirepSourceSnapshot(pireps), 'Invalid aircraft-report source snapshot');
  fresh(pireps.checkedAt, INFO_FRESHNESS.advisory, 'PIREPs source check');
  const reports = (await read('/api/weather/metars.geojson?ids=KSFO')).json(); assert.ok(isMetarFeatureCollection(reports));
  const tafs = (await read('/api/weather/tafs.json?ids=KSFO')).json(); assert.ok(Array.isArray(tafs) && tafs.every(isTafReport));
  const archive = await read('/api/weather/station-history.json?id=KSFO');
  const history = archive.json();
  assert.ok(archive.body.length <= STATION_HISTORY_BYTES && isStationHistory(history) && history.station === 'KSFO',
    'Invalid KSFO station history');
  fresh(history.asOf, 60_000, 'Station history response');
  for (const product of ['metar', 'taf'] as const) {
    const status = isRecord(health.reports) ? health.reports[product] : undefined;
    assert.ok(isRecord(status) && status.historyError === null, `${product} history writer unavailable`);
    const imported = history.backfill?.[product];
    if (imported && imported.status !== 'ready' && !history.filling?.includes(product)) {
      warnings.push(`${product}-history:${imported.status}`);
    }
  }
  const document = (await read('/api/notams/tfrs')).json();
  assert.ok(isTfrSnapshot(document), 'Invalid TFR snapshot');
  const tfrs = decodeTfrSnapshot(document);
  fresh(tfrs.checkedAt, TFR_STALE_MS, 'TFR source check');
  if (tfrs.error) {
    assert.ok(tfrSourceConflictsOnly(tfrs, Date.now()), 'TFR snapshot unavailable or degraded');
    warnings.push(`tfr-source-validity-conflicts:${tfrs.issues!.length}`);
  }
  const feed = (await read('/api/notams/healthz')).json(); assert.ok(isNotamFeedStatus(feed));
  if (notams === 'disabled') {
    assert.equal(feed.state, 'disabled'); assert.equal(feed.enabled, false);
    await read('/api/notams/airports?faaId=SFO&icaoId=KSFO', 503);
    await read('/api/notams/navaids?navaidId=SAU', 503);
    await read('/api/notams/regions?artccId=ZOA', 503);
  } else {
    checkFeed(feed);
    assert.ok(isRecord(health.notamReconciliation), 'NOTAM reconciliation status missing');
    if (health.notamReconciliation.error !== null && retained?.reconciliation) {
      const { fullSyncAt, ...failure } = retained.reconciliation;
      assert.equal(health.notamReconciliation.error, failure.code, 'NOTAM reconciliation failure changed');
      assert.deepEqual(health.notamReconciliation.lastFailure, failure, 'NOTAM reconciliation failure changed');
      assert.equal(health.notamReconciliation.lastAttemptAt, failure.attemptedAt, 'New NOTAM reconciliation attempt');
      assert.equal(health.notamReconciliation.fullSyncAt, fullSyncAt, 'NOTAM reconciliation baseline changed');
      assert.equal(feed.fullSyncAt, fullSyncAt, 'NOTAM reconciliation baseline changed');
      warnings.push(`retained-notam-reconciliation:${failure.code}:${failure.at}`);
    } else assert.equal(health.notamReconciliation.error, null, 'NOTAM reconciliation failed');
    const { blocking, metadata, historicalWarnings } = notamHealthCounts(feed);
    if (blocking) warnings.push(`unresolved-notam-records:${blocking}`);
    if (historicalWarnings) warnings.push(`historical-notam-issues:${historicalWarnings}`);
    if (metadata > 0) notices.push(`notam-association-metadata:${metadata}`);
    assert.ok(feed.fullSyncAt !== null);
    if (options.allowOverdueFullSync && feed.fullSyncAt <= Date.now() && !freshAt(feed.fullSyncAt, Date.now(), INFO_FRESHNESS.fullSync, 0)) {
      warnings.push('full-sync-overdue');
    } else fresh(feed.fullSyncAt, INFO_FRESHNESS.fullSync, 'NOTAM full synchronization', 0);
    const airport = (await read('/api/notams/airports?faaId=SFO&icaoId=KSFO')).json(); assert.ok(isNotamAirportSnapshot(airport));
    checkFeed(airport.feed);
    const navaid = (await read('/api/notams/navaids?navaidId=SAU')).json(); assert.ok(isNotamNavaidSnapshot(navaid), 'Invalid navaid snapshot');
    assert.deepEqual(navaid.query, { navaidId: 'SAU' });
    checkFeed(navaid.feed);
    const region = (await read('/api/notams/regions?artccId=ZOA')).json(); assert.ok(isNotamRegionSnapshot(region), 'Invalid regional snapshot');
    assert.deepEqual(region.query, { artccId: 'ZOA' });
    checkFeed(region.feed);
  }
  return { origin, checkedAt: new Date().toISOString(), reads, notams, warnings, notices, source: health.source, health };
}

if (import.meta.main) {
  try {
    const mode = process.argv[3] ?? 'disabled';
    assert.ok(mode === 'disabled' || mode === 'staging' || mode === 'production', 'Invalid NOTAM mode');
    assert.ok(process.argv[2], 'Supply the info API origin');
    const args = process.argv.slice(4);
    assert.ok(args.every(arg => arg === '--allow-overdue-full-sync' || /^--allow-unresolved-notams=\d+$/.test(arg) ||
      arg.startsWith('--retained-failures=')), 'Unknown probe option');
    const retainedPaths = args.filter(arg => arg.startsWith('--retained-failures='));
    assert.ok(retainedPaths.length <= 1, 'Duplicate retained failures');
    const retainedFailures = retainedPaths[0] ? JSON.parse(await readFile(retainedPaths[0].slice('--retained-failures='.length), 'utf8')) : undefined;
    console.log(JSON.stringify(await checkInfoApi(process.argv[2], mode, { allowOverdueFullSync: args.includes('--allow-overdue-full-sync'),
      maxUnresolvedNotams: Number(args.find(arg => arg.startsWith('--allow-unresolved-notams='))?.split('=')[1] ?? 0), retainedFailures })));
  } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
}
