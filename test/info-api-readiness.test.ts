import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RADAR_MOTION_ROOT, progsCoverageSource, type RadarMotionSnapshot, type RadarMotionCatalog } from '@zlayer/contracts';
import { pressureFixture } from './fixtures/global-pressure';
import { GLOBAL_PRESSURE_PROCESSING } from '@zlayer/contracts';
import { checkInfoApi } from '../tools/check-info-api';
import { modelPath, SOURCE_ROOT, type NativeManifest } from '../src/layers/weather-awc/grids/native-source';
import { NATIVE_CATALOG_PUBLICATION, type NativeCatalog } from '../src/layers/weather-awc/grids/native-catalog';
import { windBlockGroups } from '../src/layers/weather-awc/grids/wind-blocks';
import { windBlockResource } from '../tools/info-server/processing';
import { windBlockRange } from '../tools/info-server/wind-blocks';
import { digest, type Payload } from '../tools/info-server/upstream';
import { resourceFor } from '../tools/info-server/weather-resources';
import { fixtureWeather } from './fixtures/info-server';
import { advisorySnapshot, WEATHER_NOW } from './fixtures/awc-advisories';
import { radarFixture } from './fixtures/radar';
import { notamSnapshot } from './fixtures/notams';
import tfrConflict from './fixtures/tfr-validity-conflict.json' with { type: 'json' };

const HOUR = 3600_000, MINUTE = 60_000;
// The fixture map uses the backend's stable resource keys.
function fixturePath(input: RequestInfo | URL) {
  const url = new URL(String(input));
  if (url.pathname === '/info-server/healthz') return '/api/weather/healthz';
  assert.ok(url.pathname.startsWith('/info-server/api/'), url.href);
  return url.pathname.slice('/info-server'.length) + url.search;
}

function shiftRun(manifest: NativeCatalog, hours: number) {
  manifest.runTime += hours * HOUR; manifest.generation = `${manifest.product}-${manifest.runTime}`;
  for (const frame of [...manifest.frames, ...manifest.surfaceFrames ?? []]) {
    frame.validTime += hours * HOUR;
    const lead = (frame.validTime - manifest.runTime) / HOUR;
    frame.sources = [modelPath(manifest.product, manifest.runTime, lead),
      ...(manifest.product === 'clouds' ? [] : [modelPath('clouds', manifest.runTime, 0)])].map(path => SOURCE_ROOT + path);
    for (const [field, record] of Object.entries(frame.records)) record.path = modelPath(field === 'terrain' ? 'clouds' : manifest.product,
      manifest.runTime, field === 'terrain' ? 0 : lead);
  }
}

test('deployment readiness requires current weather as well as authenticated saved files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'info-readiness-')), app = await fixtureWeather(directory);
  const responses = new Map<string, Pick<Payload, 'body' | 'headers'>>();
  const json = (path: string, value: unknown) => responses.set(path, { body: Buffer.from(JSON.stringify(value)), headers: {} });
  try {
    for (const product of ['clouds', 'icing', 'winds'] as const) {
      const catalog = await app.processing.catalog(product);
      responses.set(`/api/weather/grids/${product}.json`, { ...catalog, headers: { 'x-weather-catalog': NATIVE_CATALOG_PUBLICATION } });
    }
    const winds = await app.warmForecast('winds', manifest => [manifest.frames.find(frame => frame.validTime === WEATHER_NOW && frame.pressureHpa === 800)!], true);
    const group = windBlockGroups(winds).find(group => group.frames.some(frame => frame.validTime === WEATHER_NOW && frame.pressureHpa === 800))!;
    const resource = windBlockResource(winds, group), saved = await app.cache.open(resource); assert.ok(saved);
    try {
      const range = await windBlockRange(saved.handle, saved.offset, saved.length, 45), chunks: Buffer[] = [];
      for await (const chunk of saved.handle.createReadStream({ start: range.offset, end: range.offset + range.length - 1, autoClose: false })) chunks.push(chunk as Buffer);
      responses.set(`${new URL(resource.url).pathname}/45.gz`, { body: Buffer.concat(chunks),
        headers: { 'x-weather-artifact': `${saved.entry.headers['x-weather-artifact']}/45` } });
    } finally { await saved.handle.close(); }
    await app.warmProgs();
    for (const product of ['analysis', 'forecast', 'coverage']) {
      const path = `/api/weather/progs/${product}.json`, saved = await app.cache.read(resourceFor(path)); assert.ok(saved);
      responses.set(path, saved);
      const catalog = JSON.parse(saved.body.toString()) as { frames: { path?: string; file?: { path: string } }[] };
      for (const frame of catalog.frames) {
        const path = frame.path ?? frame.file?.path;
        if (path) responses.set(`/api/weather/progs/${path}`, (await app.cache.read(resourceFor(`/api/weather/progs/${path}`)))!);
      }
    }
    json('/api/notams/healthz', app.notams.status);
    responses.set('/api/weather/airport-stations.json', await app.cache.get(resourceFor('/api/weather/airport-stations.json')));
  } finally { await app.close(); await rm(directory, { recursive: true, force: true }); }
  const radar = radarFixture(); json('/api/weather/radar/latest.json', radar.catalog);
  for (const [path, body] of radar.files) responses.set(`/api/weather/radar/${path}`, { body, headers: {} });
  const motion: RadarMotionSnapshot = { schemaVersion: 1, scans: [{ site: 'KTLX', observedAt: WEATHER_NOW - MINUTE,
    source: `${RADAR_MOTION_ROOT}SI.ktlx/sn.last`, sourceHash: 'a'.repeat(64), tracks: [] }] };
  const motionBody = Buffer.from(JSON.stringify(motion)), hash = digest(motionBody);
  const motionCatalog: RadarMotionCatalog = { schemaVersion: 1, checkedAt: WEATHER_NOW, unavailable: [],
    files: [{ path: `motion/${hash}.json`, sha256: hash, byteLength: motionBody.length, availableAt: WEATHER_NOW }] };
  json('/api/weather/radar/motion/latest.json', motionCatalog);
  responses.set(`/api/weather/radar/motion/${hash}.json`, { body: motionBody, headers: {} });
  const pressure = pressureFixture(WEATHER_NOW);
  responses.set('/api/weather/progs/global-pressure.json', { body: Buffer.from(JSON.stringify(pressure.catalog)),
    headers: { 'x-weather-catalog': GLOBAL_PRESSURE_PROCESSING } });
  for (const [path, body] of pressure.files) responses.set(`/api/weather/progs/global-pressure/${path}`, { body, headers: {} });
  const ready = { ready: true };
  const weatherSources = ['clouds', 'icing', 'winds', 'progs.analysis', 'progs.forecast', 'progs.coverage', 'progs.global-pressure', 'radar', 'radarMotion',
    'advisory.gairmet', 'advisory.sigmet', 'advisory.cwa', 'pireps', 'metar', 'taf'];
  json('/api/weather/healthz', { ok: true, reports: { metar: { historyError: null }, taf: { historyError: null } },
    forecasts: { clouds: ready, icing: ready, winds: ready },
    progs: { analysis: ready, forecast: ready }, progsCoverage: ready, globalPressure: ready, radar: ready, radarMotion: ready,
    readiness: { sources: Object.fromEntries(weatherSources.map(name => [name,
      { available: true, fresh: true, coverage: ['radar', 'radarMotion', 'progs.coverage'].includes(name) ? 'partial' : 'complete', error: null }])) } });
  for (const product of ['gairmet', 'sigmet', 'cwa'] as const) json(`/api/weather/advisories/${product}.json`, advisorySnapshot(product));
  json('/api/weather/metars.geojson?ids=KSFO', { type: 'FeatureCollection', features: [] });
  json('/api/weather/pireps.json', { schemaVersion: 2, checkedAt: WEATHER_NOW, source: 'AWC fixture', records: [] });
  json('/api/weather/tafs.json?ids=KSFO', []);
  const historyPath = '/api/weather/station-history.json?id=KSFO';
  json(historyPath, { schemaVersion: 1, station: 'KSFO', asOf: WEATHER_NOW, metarCoverage: [], tafCoverage: [],
    observations: [], forecasts: [], filling: ['metar', 'taf'] });
  json('/api/notams/tfrs', { schemaVersion: 1, source: 'FAA-TFR', checkedAt: WEATHER_NOW, notices: [], issues: [] });
  json('/api/notams/airports?faaId=SFO&icaoId=KSFO', { error: 'disabled' });
  json('/api/notams/navaids?navaidId=SAU', { error: 'disabled' });
  json('/api/notams/regions?artccId=ZOA', { error: 'disabled' });

  type Edit = { path: string; update: (value: any) => void; error?: RegExp; warnings?: string[] };
  const tfrIssue = { ...tfrConflict.index, reason: 'detail-invalid', retainedCheckedAt: null,
    validityConflict: { ...tfrConflict.conflict, checkedAt: WEATHER_NOW } };
  const edits: Edit[] = [
    { path: historyPath, update: v => { v.station = 'KOAK'; }, error: /Invalid KSFO station history/ },
    { path: historyPath, update: v => { v.asOf -= 2 * MINUTE; }, error: /Station history response: stale/ },
    { path: historyPath, update: v => { delete v.filling; v.backfill = { taf: { checkedAt: WEATHER_NOW, status: 'partial' } }; },
      warnings: ['taf-history:partial'] },
    { path: '/api/weather/healthz', update: v => { v.reports.metar.historyError = 'SQLITE_FULL'; }, error: /metar history writer unavailable/ },
    ...[
      { issues: [tfrIssue], warnings: ['tfr-source-validity-conflicts:1'] },
      { issues: [{ ...tfrIssue, validityConflict: undefined }], error: /TFR snapshot unavailable or degraded/ },
      { issues: [{ ...tfrIssue, validityConflict: { ...tfrIssue.validityConflict, checkedAt: WEATHER_NOW - 15 * MINUTE } }], error: /TFR snapshot unavailable or degraded/ },
      { issues: [tfrIssue, { ...tfrIssue, id: '6/9999', reason: 'detail-unavailable', validityConflict: undefined }], error: /TFR snapshot unavailable or degraded/ },
    ].map(({ issues, ...expected }) => ({ path: '/api/notams/tfrs', update: (v: any) => Object.assign(v, { issues, error: 'incomplete-details' }), ...expected })),
    { path: '/api/weather/airport-stations.json', update: v => { v.stations = []; }, error: /Invalid airport station catalog/ },
    { path: '/api/weather/airport-stations.json', update: v => { v.stations[0].coordinates = [0, 91]; }, error: /Invalid airport station catalog/ },
    { path: '/api/weather/airport-stations.json', update: v => { v.checkedAt -= 7 * HOUR; v.publishedAt -= 7 * HOUR; }, error: /Airport station source check: stale/ },
    { path: '/api/weather/airport-stations.json', update: v => { v.checkedAt += MINUTE; }, error: /Airport station source check: stale or future/ },
    { path: '/api/weather/progs/global-pressure.json', update: v => { v.frames.pop(); }, error: /Invalid global pressure catalog/ },
    { path: '/api/weather/progs/global-pressure.json', update: v => { v.checkedAt -= 11 * MINUTE; }, error: /source check: stale/ },

    { path: '/api/weather/pireps.json', update: v => { v.records = ['<AircraftReport/>']; }, warnings: [] },
    { path: '/api/weather/pireps.json', update: v => { v.records = ['<AircraftReport><quality_control_flags><bad_location>TRUE</bad_location></quality_control_flags></AircraftReport>']; }, warnings: [] },
    { path: '/api/weather/pireps.json', update: v => { v.records = [null]; }, error: /Invalid aircraft-report source snapshot/ },
    { path: '/api/weather/pireps.json', update: v => { v.checkedAt -= 11 * MINUTE; }, error: /source check: stale/ },
    { path: '/api/weather/healthz', update: v => { delete v.readiness; }, error: /Weather readiness status missing/ },
    ...weatherSources.flatMap(name => [
      { path: '/api/weather/healthz', update: (v: any) => { delete v.readiness.sources[name]; }, error: /readiness status missing/ },
      { path: '/api/weather/healthz', update: (v: any) => { v.readiness.sources[name].available = false; }, error: /unavailable/ },
      { path: '/api/weather/healthz', update: (v: any) => { v.readiness.sources[name].fresh = false; }, error: /stale or future source/ },
      { path: '/api/weather/healthz', update: (v: any) => { v.readiness.sources[name].error = 'source refresh failed'; }, error: /source refresh failed/ },
    ]),
    ...['gairmet', 'sigmet', 'cwa'].flatMap(product => [
      { path: `/api/weather/advisories/${product}.json`, update: (v: any) => {
        v.schemaVersion = 2; v.issues = [{ id: `${product}:issue:review`, issuer: 'TEST', identifier: 'TEST',
          reason: 'invalid-geometry', sourceFeature: '{"type":"Feature","geometry":null}' }];
      }, error: /incomplete advisory coverage/ },
      { path: `/api/weather/advisories/${product}.json`, update: (v: any) => { v.checkedAt -= 11 * MINUTE; }, error: /source check: stale/ },
      { path: `/api/weather/advisories/${product}.json`, update: (v: any) => { v.checkedAt += MINUTE; }, error: /source check: stale or future/ },
      { path: `/api/weather/advisories/${product}.json`, update: (v: any) => { Object.assign(v, advisorySnapshot(product === 'gairmet' ? 'sigmet' : 'gairmet')); }, error: /invalid advisory snapshot/ },
    ]),
    ...['clouds', 'icing', 'winds'].flatMap(product => [
      { path: `/api/weather/grids/${product}.json`, update: (v: NativeManifest) => { v.checkedAt = v.publishedAt = WEATHER_NOW - 91 * MINUTE; shiftRun(v, -1); }, error: /source check: stale/ },
      { path: `/api/weather/grids/${product}.json`, update: (v: NativeManifest) => { v.checkedAt = v.publishedAt = WEATHER_NOW + MINUTE; }, error: /source check: stale or future/ },
      { path: `/api/weather/grids/${product}.json`, update: (v: NativeManifest) => shiftRun(v, -24), error: /model run: stale/ },
    ]),
    ...['analysis', 'forecast', 'coverage'].flatMap(product => [
      { path: `/api/weather/progs/${product}.json`, update: (v: any) => { v.checkedAt -= 11 * MINUTE; }, error: /source check: stale/ },
      { path: `/api/weather/progs/${product}.json`, update: (v: any) => { v.checkedAt += MINUTE; v.frames.forEach((f: any) => { f.checkedAt += MINUTE; }); }, error: /source check: stale or future/ },
    ]),
    { path: '/api/weather/progs/analysis.json', update: v => { v.frames[0].validTime -= 6 * HOUR; v.frames[0].referenceTime -= 6 * HOUR; }, error: /Surface analysis: stale/ },
    { path: '/api/weather/radar/latest.json', update: v => { v.checkedAt -= 16 * MINUTE; v.files.forEach((f: any) => {
      f.observedAt -= 16 * MINUTE; f.path = `${f.site}/${f.observedAt}-${f.sha256}.json`;
    }); }, error: /Radar source check: stale/ },
    ...[-16 * MINUTE, 3 * MINUTE].map(delta => ({ path: '/api/weather/radar/latest.json', update: (v: any) => {
      const f = v.files.find((f: any) => f.site === 'CONUS'); f.observedAt += delta; f.path = `${f.site}/${f.observedAt}-${f.sha256}.json`;
    }, error: /National radar observation: stale or future/ })),
    { path: '/api/weather/radar/motion/latest.json', update: v => { v.checkedAt -= 16 * MINUTE; v.files[0].availableAt -= 16 * MINUTE; }, error: /Storm motion source check: stale/ },
    { path: '/api/weather/radar/motion/latest.json', update: v => { v.files[0].availableAt -= 16 * MINUTE; }, error: /Storm motion collection: stale/ },
    { path: '/api/weather/radar/motion/latest.json', update: v => { v.files = []; }, error: /Current storm motion snapshot is missing/ },
  ];
  const cases = [{ name: 'current weather, including a quiet storm scan', edit: undefined },
    ...edits.map((edit, index) => ({ name: `${index}: ${edit.path} ${edit.error?.source ?? 'visible source warning'}`, edit }))];
  for (const { name, edit } of cases) await t.test(name, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      const path = fixturePath(input);
      const artifact = /^\/api\/weather\/grids\/.+-([a-f0-9]{64})\.zw[pt]\.gz$/.exec(path);
      // Numeric format/conversion has separate integration coverage. This check
      // exercises the deployment probe's transport, identity and freshness gates.
      const saved = responses.get(path) ?? (artifact ? { body: Buffer.from('prepared grid'), headers: { 'x-weather-artifact': artifact[1]! } } : undefined);
      assert.ok(saved, `Unexpected readiness request: ${path}`);
      let body = saved.body;
      if (edit?.path === path) { const value = JSON.parse(body.toString()); edit.update(value); body = Buffer.from(JSON.stringify(value)); }
      return new Response(Uint8Array.from(body), { status: /^\/api\/notams\/(airports|navaids|regions)/.test(path) ? 503 : 200,
        headers: { ...saved.headers, 'cache-control': 'no-store', 'x-weather-sha256': digest(body) } });
    });
    if (edit?.error) await assert.rejects(checkInfoApi('https://info.test'), edit.error);
    else {
      const result = await checkInfoApi('https://info.test'); assert.ok(result.reads > 25);
      assert.deepEqual(result.warnings, edit?.warnings ?? []);
    }
    if (edit?.path === '/api/weather/healthz' && edit.error) await assert.rejects(checkInfoApi('https://info.test', 'production',
      { allowOverdueFullSync: true, maxUnresolvedNotams: 1 }), edit.error, 'NOTAM exceptions cannot waive weather failures');
  });
  await t.test('advertised canonical G-AIRMET endpoint is checked instead of the compatibility projection', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW }); let canonical = false;
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      const path = fixturePath(input);
      assert.notEqual(path, '/api/weather/advisories/gairmet.json');
      const artifact = /\/grids\/.+-([a-f0-9]{64})\.zw[pt]\.gz$/.exec(path);
      const saved = responses.get(path === '/api/weather/advisories/gairmet-v3.json' ? '/api/weather/advisories/gairmet.json' : path)
        ?? (artifact ? { body: Buffer.from('prepared grid'), headers: { 'x-weather-artifact': artifact[1]! } } : undefined);
      assert.ok(saved); let body = saved.body;
      if (path === '/api/weather/healthz') {
        const value = JSON.parse(body.toString()); value.advisories = { gairmet: { endpoint: '/api/weather/advisories/gairmet-v3.json' } };
        body = Buffer.from(JSON.stringify(value));
      }
      if (path === '/api/weather/advisories/gairmet-v3.json') canonical = true;
      return new Response(Uint8Array.from(body), { status: /^\/api\/notams\/(airports|navaids|regions)/.test(path) ? 503 : 200,
        headers: { ...saved.headers, 'cache-control': 'no-store', 'x-weather-sha256': digest(body) } });
    });
    await checkInfoApi('https://info.test'); assert.equal(canonical, true);
  });
  await t.test('reviewed MRMS distribution gaps preserve exact artifacts and never waive other readiness failures', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW }); let change = '';
    const stale = radarFixture(WEATHER_NOW - 20 * MINUTE); stale.catalog.checkedAt = WEATHER_NOW;
    const national = stale.catalog.files.find(file => file.site === 'CONUS')!;
    const baseline = { observedAt: national.observedAt, source: national.source,
      sourceHash: national.sourceHash, artifactSha256: national.sha256 };
    const options = { retainedFailures: { mrmsGap: baseline } };
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      const path = fixturePath(input);
      const artifact = /\/grids\/.+-([a-f0-9]{64})\.zw[pt]\.gz$/.exec(path);
      const staleFile = stale.files.get(path.replace('/api/weather/radar/', ''));
      const saved = responses.get(path) ?? (staleFile ? { body: staleFile, headers: {} }
        : artifact ? { body: Buffer.from('prepared grid'), headers: { 'x-weather-artifact': artifact[1]! } } : undefined);
      assert.ok(saved, path); let body = saved.body;
      if (change !== 'recovered' && path === '/api/weather/healthz') {
        const health = JSON.parse(body.toString());
        health.radar = { ready: true, checkedAt: WEATHER_NOW, observedAt: national.observedAt,
          error: change === 'different-error' ? 'decode failure' : 'Error: No current MRMS composite' };
        Object.assign(health.readiness.sources.radar, { fresh: false, checkedAt: WEATHER_NOW });
        if (change === 'stale-check') health.readiness.sources.radar.checkedAt -= 16 * MINUTE;
        if (change === 'unavailable') health.readiness.sources.radar.available = false;
        if (change === 'different-time') health.radar.observedAt -= MINUTE;
        if (change === 'forecast') health.readiness.sources.winds.fresh = false;
        body = Buffer.from(JSON.stringify(health));
      } else if (change !== 'recovered' && path === '/api/weather/radar/latest.json') {
        const catalog = structuredClone(stale.catalog);
        if (change === 'different-source') catalog.files[0]!.sourceHash = 'b'.repeat(64);
        body = Buffer.from(JSON.stringify(catalog));
      } else if (change === 'corrupt-file' && staleFile) body = Buffer.from('changed');
      return new Response(Uint8Array.from(body), { status: /^\/api\/notams\/(airports|navaids|regions)/.test(path) ? 503 : 200,
        headers: { ...saved.headers, 'cache-control': 'no-store', 'x-weather-sha256': digest(body) } });
    });
    await assert.rejects(checkInfoApi('https://info.test'), /radar: stale/);
    assert.deepEqual((await checkInfoApi('https://info.test', 'disabled', options)).warnings,
      [`radar:retained-mrms-gap:${national.observedAt}`]);
    for (change of ['different-error', 'different-time', 'different-source', 'stale-check', 'unavailable', 'forecast', 'corrupt-file'])
      await assert.rejects(checkInfoApi('https://info.test', 'disabled', options), change);
    change = '';
    for (const mrmsGap of [{ ...baseline, artifactSha256: 'c'.repeat(64) }, { ...baseline, source: 'https://example.invalid/radar' }])
      await assert.rejects(checkInfoApi('https://info.test', 'disabled', { retainedFailures: { mrmsGap } }));
    change = 'recovered';
    assert.deepEqual((await checkInfoApi('https://info.test', 'disabled', options)).warnings, []);
  });
  await t.test('reviewed G-AIRMET geometry is pinned to exact source bytes and cannot waive freshness or other failures', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW }); let change = '';
    const issue = { id: 'gairmet:issue:abc123', issuer: 'SIERRA', identifier: '1E', reason: 'invalid-geometry',
      sourceFeature: '{"type":"Feature","geometry":null}' };
    const options = { retainedFailures: { gairmetGeometry: { issues: [
      { id: issue.id, sourceFeatureSha256: digest(Buffer.from(issue.sourceFeature)) },
      { id: 'gairmet:issue:abc456', sourceFeatureSha256: 'a'.repeat(64) },
    ] } } };
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      const path = fixturePath(input);
      const artifact = /\/grids\/.+-([a-f0-9]{64})\.zw[pt]\.gz$/.exec(path);
      const saved = responses.get(path === '/api/weather/advisories/gairmet-v3.json' ? '/api/weather/advisories/gairmet.json' : path)
        ?? (artifact ? { body: Buffer.from('prepared grid'), headers: { 'x-weather-artifact': artifact[1]! } } : undefined);
      assert.ok(saved); let body = saved.body;
      if (path === '/api/weather/healthz' || path.startsWith('/api/weather/advisories/')) {
        const value = JSON.parse(body.toString());
        if (path.endsWith('healthz')) {
          value.advisories = { gairmet: { endpoint: '/api/weather/advisories/gairmet-v3.json' } };
          const state = value.readiness.sources['advisory.gairmet'];
          state.error = change === 'recovered' ? null : change === 'transport' ? 'source-http-503' : 'incomplete-advisories';
          if (change === 'stale-health') state.fresh = false;
          if (change === 'forecast') value.readiness.sources.winds.fresh = false;
        } else if (path.includes('gairmet')) {
          value.schemaVersion = change === 'recovered' ? 1 : 2;
          if (change === 'recovered') delete value.issues;
          else value.issues = [{ ...issue }];
          if (change === 'different-id') value.issues[0].id = 'gairmet:issue:ffff';
          if (change === 'different-bytes') value.issues[0].sourceFeature += ' ';
          if (change === 'different-reason') value.issues[0].reason = 'invalid-time';
          if (change === 'truncated') value.issues[0].sourceFeatureTruncated = true;
          if (change === 'duplicate') value.issues.push({ ...issue });
          if (change === 'stale-snapshot') value.checkedAt -= 11 * MINUTE;
          if (change === 'future-snapshot') value.checkedAt += MINUTE;
        } else if (change === 'other-family') {
          value.schemaVersion = 2; value.issues = [{ ...issue, id: `${value.product}:issue:abc123` }];
        }
        body = Buffer.from(JSON.stringify(value));
      }
      return new Response(Uint8Array.from(body), { status: /^\/api\/notams\/(airports|navaids|regions)/.test(path) ? 503 : 200,
        headers: { ...saved.headers, 'cache-control': 'no-store', 'x-weather-sha256': digest(body) } });
    });
    await assert.rejects(checkInfoApi('https://info.test'), /source refresh failed/);
    assert.deepEqual((await checkInfoApi('https://info.test', 'disabled', options)).warnings, ['retained-gairmet-geometry:1']);
    for (change of ['different-id', 'different-bytes', 'different-reason', 'truncated', 'duplicate', 'stale-snapshot',
      'future-snapshot', 'stale-health', 'transport', 'forecast', 'other-family'])
      await assert.rejects(checkInfoApi('https://info.test', 'disabled', options), change);
    change = 'recovered';
    assert.deepEqual((await checkInfoApi('https://info.test', 'disabled', options)).warnings, []);
    const baseline = options.retainedFailures.gairmetGeometry;
    for (const invalid of [null, {}, { issues: [] }, { ...baseline, extra: true }, { issues: [baseline.issues[0], baseline.issues[0]] },
      { issues: [{ ...baseline.issues[0], sourceFeatureSha256: 'invalid' }] }, { issues: [{ ...baseline.issues[0], id: 'sigmet:issue:abc123' }] }])
      await assert.rejects(checkInfoApi('https://info.test', 'disabled', { retainedFailures: { gairmetGeometry: invalid as any } }), /Invalid G-AIRMET/);
  });
  await t.test('missing-analysis baseline preserves exact retained artifacts and cannot waive other errors', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW }); let change = '';
    const analysisTime = WEATHER_NOW - 8 * HOUR, checkedAt = WEATHER_NOW - 11 * MINUTE;
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      const path = fixturePath(input);
      const artifact = /\/grids\/.+-([a-f0-9]{64})\.zw[pt]\.gz$/.exec(path);
      const saved = responses.get(path) ?? (artifact ? { body: Buffer.from('prepared grid'), headers: { 'x-weather-artifact': artifact[1]! } } : undefined);
      assert.ok(saved); let body = saved.body;
      if (path === '/api/weather/healthz' || ['/api/weather/progs/analysis.json', '/api/weather/progs/coverage.json'].includes(path)) {
        const value = JSON.parse(body.toString());
        if (path.endsWith('healthz')) {
          const status = { ready: true, checkedAt, error: 'AWC catalog has no surface analysis' };
          value.progs.analysis = { ...status, validTimes: [analysisTime] }; value.progsCoverage = { ...status, analysisTime };
          for (const name of ['progs.analysis', 'progs.coverage']) Object.assign(value.readiness.sources[name], status, { fresh: false });
          if (change === 'other-error') value.progsCoverage.error = 'other error';
          if (change === 'forecast') value.readiness.sources['progs.forecast'].fresh = false;
          if (change === 'different-check') value.progs.analysis.checkedAt--;
        } else {
          value.checkedAt = checkedAt;
          value.frames[0].validTime = analysisTime;
          if (path.endsWith('analysis.json')) value.frames[0].referenceTime = analysisTime;
          else { value.frames[0].chartReferenceTime = analysisTime; value.frames[0].source = progsCoverageSource(analysisTime, analysisTime); }
          if (change === 'different-artifact') value.checkedAt--;
        }
        body = Buffer.from(JSON.stringify(value));
      }
      return new Response(Uint8Array.from(body), { status: /^\/api\/notams\/(airports|navaids|regions)/.test(path) ? 503 : 200,
        headers: { ...saved.headers, 'cache-control': 'no-store', 'x-weather-sha256': digest(body) } });
    });
    const options = { retainedFailures: { missingAnalysis: { analysisTime, analysisCheckedAt: checkedAt, coverageCheckedAt: checkedAt } } };
    await assert.rejects(checkInfoApi('https://info.test'), /stale/);
    const result = await checkInfoApi('https://info.test', 'disabled', options);
    assert.ok(result.warnings.some(value => value.includes('retained-missing-analysis')));
    for (change of ['other-error', 'forecast', 'different-check', 'different-artifact']) await assert.rejects(checkInfoApi('https://info.test', 'disabled', options), change);
  });
  await t.test('recent collection cannot freshen old storm observations', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
    const stale = structuredClone(motion); stale.scans[0]!.observedAt -= 16 * MINUTE;
    const body = Buffer.from(JSON.stringify(stale)), sha256 = digest(body), file = { ...motionCatalog.files[0]!, path: `motion/${sha256}.json`, sha256, byteLength: body.length };
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      const path = fixturePath(input);
      const artifact = /^\/api\/weather\/grids\/.+-([a-f0-9]{64})\.zw[pt]\.gz$/.exec(path);
      const saved = path === '/api/weather/radar/motion/latest.json' ? { body: Buffer.from(JSON.stringify({ ...motionCatalog, files: [file] })), headers: {} }
        : path === `/api/weather/radar/${file.path}` ? { body, headers: {} }
          : responses.get(path) ?? { body: Buffer.from('prepared grid'), headers: { 'x-weather-artifact': artifact?.[1] ?? '' } };
      return new Response(Uint8Array.from(saved.body), { headers: { ...saved.headers, 'cache-control': 'no-store', 'x-weather-sha256': digest(saved.body) } });
    });
    await assert.rejects(checkInfoApi('https://info.test'), /No current storm motion observations/);
  });
  const reconciliation = { state: 'current', error: null };
  const enabledCases: { name: string; failure?: string; reconciliation: unknown; error?: RegExp }[] = [
    { name: 'ready', reconciliation },
    { name: 'missing-route', failure: 'missing-route', reconciliation, error: /HTTP 404/ },
    { name: 'wrong-scope', failure: 'wrong-scope', reconciliation, error: /Invalid navaid snapshot/ },
    { name: 'wrong-station', failure: 'wrong-station', reconciliation, error: /SAU/ },
    { name: 'old-full-sync', failure: 'old-full-sync', reconciliation: { state: 'overdue', error: null }, error: /NOTAM full synchronization/ },
    { name: 'source-issue', failure: 'source-issue', reconciliation, error: /Unexpected unresolved/ },
    { name: 'metadata-only', failure: 'metadata-only', reconciliation },
    { name: 'historical-only', failure: 'historical-only', reconciliation },
    { name: 'historical metadata', failure: 'historical-metadata', reconciliation },
    { name: 'mixed historical', failure: 'historical-mixed', reconciliation },
    { name: 'failed sync with historical metadata', failure: 'historical-metadata', reconciliation: { state: 'failed', error: 'source-http-502' }, error: /NOTAM reconciliation failed/ },
    { name: 'historical with failed reconciliation', failure: 'historical-only', reconciliation: { state: 'failed', error: 'source-http-502' }, error: /NOTAM reconciliation failed/ },
    { name: 'blocking-association', failure: 'blocking-association', reconciliation, error: /Unexpected unresolved/ },
    { name: 'stale with metadata warning', failure: 'metadata-stale', reconciliation, error: /NOTAM source check: stale/ },
    { name: 'failed sync with metadata diagnostic', failure: 'metadata-only', reconciliation: { state: 'failed', error: 'source-http-502' }, error: /NOTAM reconciliation failed/ },
    { name: 'pending replacement', reconciliation: { state: 'pending', error: null } },
    ...['source-http-502', 'reconciliation-interrupted', 'reconciliation-history-invalid', 'reconciliation-history-unavailable']
      .map(code => ({ name: code, reconciliation: { state: 'failed', error: code }, error: /NOTAM reconciliation failed/ })),
    { name: 'missing reconciliation status', reconciliation: undefined, error: /NOTAM reconciliation status missing/ },
    { name: 'unavailable reconciliation status', reconciliation: null, error: /NOTAM reconciliation status missing/ },
    { name: 'missing reconciliation error field', reconciliation: { state: 'current' }, error: /NOTAM reconciliation failed/ },
  ];
  for (const { name, failure, reconciliation, error } of enabledCases) await t.test(`enabled NOTAM readiness: ${name}`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
    const airport = notamSnapshot([], { query: { faaId: 'SFO', icaoId: 'KSFO' } });
    airport.feed.checkedAt = airport.feed.watermark = WEATHER_NOW;
    airport.feed.fullSyncAt = WEATHER_NOW - (failure === 'old-full-sync' ? 25 * HOUR : 0);
    if (failure === 'source-issue' || failure === 'blocking-association' || failure?.startsWith('metadata')) Object.assign(airport.feed, { state: 'degraded', error: 'unresolved-records',
      unresolvedRecords: 1, recordCount: 1, continuity: 'incomplete', collectionContinuity: 'complete', unscopedRecords: 0 });
    if (failure === 'blocking-association') airport.feed.blockingRecords = 1;
    if (failure?.startsWith('metadata')) Object.assign(airport.feed, { blockingRecords: 0, state: 'ready', error: null });
    if (failure?.startsWith('historical')) Object.assign(airport.feed, { unresolvedRecords: 1, historicalIssues: 1, blockingRecords: 0,
      unscopedRecords: 0, recordCount: 1, continuity: 'incomplete', collectionContinuity: 'complete', state: 'ready', error: null });
    if (failure === 'historical-metadata' || failure === 'historical-mixed') airport.feed.historicalMetadataIssues = 1;
    if (failure === 'historical-mixed') Object.assign(airport.feed, { unresolvedRecords: 2, recordCount: 2, historicalIssues: 2 });
    if (failure === 'metadata-stale') airport.feed.checkedAt = WEATHER_NOW - 20 * MINUTE;
    const navaid = { ...airport, scope: 'navaid-location', associationCoverage: 'complete', query: { navaidId: 'SAU' } };
    const region = { ...airport, scope: 'region-location', associationCoverage: 'incomplete', query: { artccId: 'ZOA' } };
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      const path = fixturePath(input);
      const artifact = /^\/api\/weather\/grids\/.+-([a-f0-9]{64})\.zw[pt]\.gz$/.exec(path);
      const saved = responses.get(path) ?? (artifact ? { body: Buffer.from('prepared grid'), headers: { 'x-weather-artifact': artifact[1]! } } : undefined);
      assert.ok(saved, `Unexpected readiness request: ${path}`);
      const value = path === '/api/weather/healthz' ? { ...JSON.parse(saved.body.toString()), notamReconciliation: reconciliation }
        : path === '/api/notams/healthz' ? airport.feed
        : path.startsWith('/api/notams/airports') ? airport
          : path.startsWith('/api/notams/navaids') ? failure === 'wrong-scope' ? airport
            : failure === 'wrong-station' ? { ...navaid, query: { navaidId: 'SFO' } } : navaid
              : path.startsWith('/api/notams/regions') ? region : undefined;
      const body = value ? Buffer.from(JSON.stringify(value)) : saved.body;
      return new Response(Uint8Array.from(body), { status: failure === 'missing-route' && path.startsWith('/api/notams/navaids') ? 404 : 200,
        headers: { ...saved.headers, 'cache-control': 'no-store', 'x-weather-sha256': digest(body) } });
    });
    if (error) await assert.rejects(checkInfoApi('https://info.test', 'staging'), error);
    else {
      const result = await checkInfoApi('https://info.test', 'staging');
      assert.ok(result.reads > 25);
      assert.deepEqual(result.warnings, failure === 'historical-only' || failure === 'historical-mixed' ? ['historical-notam-issues:1'] : []);
      assert.deepEqual(result.notices, ['metadata-only', 'historical-metadata', 'historical-mixed'].includes(failure ?? '') ? ['notam-association-metadata:1'] : []);
    }
    if (failure === 'old-full-sync') assert.deepEqual((await checkInfoApi('https://info.test', 'staging',
      { allowOverdueFullSync: true })).warnings, ['full-sync-overdue'], 'an explicit rollout exception remains visible');
    if (failure === 'source-issue') assert.deepEqual((await checkInfoApi('https://info.test', 'staging',
      { maxUnresolvedNotams: 1 })).warnings, ['unresolved-notam-records:1']);
    if (error && !failure) {
      Object.assign(airport.feed, { fullSyncAt: WEATHER_NOW - 25 * HOUR, state: 'degraded', error: 'unresolved-records',
        unresolvedRecords: 1, recordCount: 1, continuity: 'incomplete', collectionContinuity: 'complete', unscopedRecords: 0 });
      await assert.rejects(checkInfoApi('https://info.test', 'staging', { allowOverdueFullSync: true, maxUnresolvedNotams: 1 }),
        error, 'explicit age and source-issue exceptions cannot waive reconciliation failures');
    }
  });
  await t.test('repair rollout preserves only the exact observed failures and still checks fresh collection and artifacts', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: WEATHER_NOW });
    const staleAnalysisAt = WEATHER_NOW - 8 * HOUR;
    const failure = { fullSyncAt: WEATHER_NOW - 25 * HOUR, attemptedAt: WEATHER_NOW - HOUR, at: WEATHER_NOW - HOUR + MINUTE, code: 'parse-failed' as const };
    const { fullSyncAt, ...lastFailure } = failure;
    const airport = notamSnapshot([], { query: { faaId: 'SFO', icaoId: 'KSFO' } });
    Object.assign(airport.feed, { checkedAt: WEATHER_NOW, watermark: WEATHER_NOW, fullSyncAt });
    let change = '';
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      const path = fixturePath(input);
      const artifact = /^\/api\/weather\/grids\/.+-([a-f0-9]{64})\.zw[pt]\.gz$/.exec(path);
      const saved = responses.get(path) ?? (artifact ? { body: Buffer.from('grid'), headers: { 'x-weather-artifact': artifact[1]! } } : undefined);
      assert.ok(saved, path);
      let body = saved.body, value: any;
      if (path === '/api/weather/healthz') {
        value = JSON.parse(body.toString());
        value.progs.analysis = { ready: true, validTimes: [staleAnalysisAt] };
        value.progsCoverage = { ready: true, analysisTime: staleAnalysisAt };
        for (const name of ['progs.analysis', 'progs.coverage']) Object.assign(value.readiness.sources[name],
          { fresh: false, checkedAt: WEATHER_NOW });
        value.notamReconciliation = { error: failure.code, fullSyncAt, lastAttemptAt: failure.attemptedAt, lastFailure: { ...lastFailure } };
        if (change === 'new-failure') value.notamReconciliation.lastFailure.at++;
        if (change === 'new-attempt') value.notamReconciliation.lastAttemptAt++;
        if (change === 'other-error') value.notamReconciliation.error = 'reconciliation-history-invalid';
        if (change === 'radar') value.readiness.sources.radar.fresh = false;
        if (change === 'old-check') value.readiness.sources['progs.analysis'].checkedAt -= 11 * MINUTE;
        if (change === 'chart-error') value.readiness.sources['progs.coverage'].error = 'download failed';
      } else if (path === '/api/weather/progs/analysis.json') {
        value = JSON.parse(body.toString());
        value.frames[0].validTime = value.frames[0].referenceTime = staleAnalysisAt - (change === 'different-analysis' ? HOUR : 0);
      } else if (path === '/api/weather/progs/coverage.json') {
        value = JSON.parse(body.toString());
        value.frames[0].validTime = value.frames[0].chartReferenceTime = staleAnalysisAt;
        value.frames[0].source = progsCoverageSource(staleAnalysisAt, staleAnalysisAt);
      } else if (path === '/api/notams/healthz') value = { ...airport.feed, ...(change === 'stale-deltas' ? { checkedAt: WEATHER_NOW - HOUR } : {}) };
      else if (path.startsWith('/api/notams/airports')) value = airport;
      else if (path.startsWith('/api/notams/navaids')) value = { ...airport, scope: 'navaid-location', query: { navaidId: 'SAU' } };
      else if (path.startsWith('/api/notams/regions')) value = { ...airport, scope: 'region-location', query: { artccId: 'ZOA' } };
      if (value) body = Buffer.from(JSON.stringify(value));
      if (change === 'damaged-artifact' && path.startsWith('/api/weather/progs/analysis/')) body = Buffer.from('{}');
      return new Response(Uint8Array.from(body), { headers: { ...saved.headers, 'cache-control': 'no-store', 'x-weather-sha256': digest(body) } });
    });
    const options = { allowOverdueFullSync: true, retainedFailures: { staleAnalysisAt, reconciliation: failure } };
    await assert.rejects(checkInfoApi('https://info.test', 'staging'), /stale/);
    const result = await checkInfoApi('https://info.test', 'staging', options);
    assert.equal(result.warnings.length, 4);
    assert.ok(result.warnings.some(warning => warning.startsWith('retained-notam-reconciliation:')));
    for (change of ['new-failure', 'new-attempt', 'other-error', 'radar', 'old-check', 'chart-error',
      'different-analysis', 'stale-deltas', 'damaged-artifact']) {
      await assert.rejects(checkInfoApi('https://info.test', 'staging', options), change);
    }
    change = '';
    await assert.rejects(checkInfoApi('https://info.test', 'staging',
      { ...options, retainedFailures: { staleAnalysisAt: WEATHER_NOW + 1 } }), /Invalid retained analysis time/);
  });
});
