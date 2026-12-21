import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { isMetarFeature, isTafReport, isStationHistory, STATION_HISTORY_MS, type ReportKind } from '@zlayer/contracts';
import { tafReportLines } from '@zlayer/domain';
import { readReportCache } from '../tools/info-server/report-source';
import { createInfoServer } from '../tools/info-server/server';
import { digest } from '../tools/info-server/upstream';
import { REPORT_MAX_AGE_MS, resourceFor } from '../tools/info-server/weather-resources';

const start = Date.parse('2026-12-21T18:00:00Z');
const xml = (kind: ReportKind, records: string[]) =>
  `<response version="2.0"><data_source name="${kind}"/><request type="retrieve"/><errors/><warnings/>
  <data num_results="${records.length}">${records.join('')}</data></response>`;
const metar = (id: string) => `<METAR><station_id>${id}</station_id>
  <raw_text><![CDATA[METAR ${id} 211755Z VRB04KT 10SM BKN012 A3002]]></raw_text>
  <observation_time>2026-12-21T17:55:00Z</observation_time><latitude>37.6</latitude><longitude>-122.3</longitude>
  <wind_dir_degrees>VRB</wind_dir_degrees><wind_speed_kt>4</wind_speed_kt>
  <visibility_statute_mi>10+</visibility_statute_mi><flight_category>MVFR</flight_category>
  <sky_condition sky_cover="BKN" cloud_base_ft_agl="1200"/></METAR>`;
const time = (hour: number) => `2026-12-21T${hour}:00:00Z`;
function period(from: number, to: number, base: number, change = '') {
  return `<forecast><fcst_time_from>${time(from)}</fcst_time_from><fcst_time_to>${time(to)}</fcst_time_to>
    ${change}<visibility_statute_mi>6+</visibility_statute_mi>
    <sky_condition sky_cover="BKN" cloud_base_ft_agl="${base}"/></forecast>`;
}
const taf = `<TAF><station_id>KSFO</station_id><issue_time>2026-12-21T17:40:00Z</issue_time>
  <valid_time_from>${time(18)}</valid_time_from><valid_time_to>${time(23)}</valid_time_to>
  <raw_text>TAF KSFO 211740Z 2118/2123 32005KT P6SM BKN050 TEMPO 2118/2120 BKN008 FM212000 31012KT P6SM BKN020 PROB30 2120/2122 BKN002</raw_text>
  ${period(20, 22, 200, '<change_indicator>PROB</change_indicator><probability>30</probability>')}
  ${period(20, 23, 2000, '<change_indicator>FM</change_indicator>')}
  ${period(18, 20, 5000)}
  ${period(18, 20, 800, '<change_indicator>TEMPO</change_indicator>')}</TAF>`;
const parse = (kind: ReportKind, body: string) => readReportCache({ kind, compressed: gzipSync(body) });

test('bulk reports use the existing station wire units, identity and coded TAF order', () => {
  const placeholder = metar('KUNK').replace('37.6', '-99.9900').replace('-122.3', '-99.9900');
  const index = parse('metar', xml('metar', [placeholder, metar('KSFO')]));
  assert.deepEqual([...index.keys()], ['KSFO']);
  const feature = JSON.parse(index.get('KSFO')!);
  assert.ok(isMetarFeature(feature));
  assert.deepEqual(feature.geometry.coordinates, [-122.3, 37.6]);
  assert.equal(feature.properties.clouds?.[0]?.base, 12);
  assert.equal(feature.properties.wdir, 'VRB');
  assert.equal(feature.properties.visib, '10+');
  assert.match(feature.properties.rawOb!, /KSFO 211755Z/);
  const report = JSON.parse(parse('taf', xml('taf', [taf])).get('KSFO')!);
  assert.ok(isTafReport(report));
  assert.deepEqual(report.fcsts.map(f => f.clouds[0]?.base), [5000, 800, 2000, 200]);
  assert.deepEqual(tafReportLines(report).map(line => line.category), ['VFR', 'IFR', 'MVFR', 'LIFR']);
  const mismatch = JSON.parse(parse('taf', xml('taf', [taf.replace('PROB30', 'PROB40')])).get('KSFO')!);
  assert.match(mismatch.rawTAF, /PROB40/);
  assert.deepEqual(mismatch.fcsts, []);
});

test('invalid, partial and ambiguous input cannot publish a station index', () => {
  const valid = xml('metar', [metar('KSFO')]);
  for (const value of [xml('metar', []), xml('metar', [metar('KSFO'), metar('KSFO')]),
    valid.slice(0, -2), valid.replace('num_results="1"', 'num_results="2"'), valid.replace('37.6', '91'),
    valid.replace('METAR KSFO', 'METAR KOAK'), valid.replace('name="metar"', 'name="taf"'), valid.replace('<errors/>', '<errors>bad</errors>'),
    valid.replace('2026-12-21', '2026-02-31'), '<!DOCTYPE response>' + valid]) {
    assert.throws(() => parse('metar', value), /Invalid AWC/);
  }
  assert.throws(() => readReportCache({ kind: 'taf', compressed: Buffer.from('bad') }), /gzip/);
});

const route = '/api/weather/metars.geojson?ids=KSFO';
const makeResponse = (body: string, modified: number) =>
  new Response(new Uint8Array(gzipSync(body)), { headers: { 'Last-Modified': new Date(modified).toUTCString() } });
async function fixture(t: TestContext, fetcher: typeof fetch, now: () => number) {
  const directory = await mkdtemp(join(tmpdir(), 'zlayer-reports-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function open() {
    const app = await createInfoServer({ directory, fetch: fetcher, now, spacing: 0, startUpdates: false });
    t.after(() => app.close());
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const address = app.server.address();
    assert.ok(address && typeof address === 'object');
    return { ...app, get: (path = route) => fetch(`http://127.0.0.1:${address.port}${path}`) };
  }
  return { ...await open(), restart: open };
}

test('one download per product serves overlapping IDs, missing stations and restarts without upstream demand', async t => {
  let now = start;
  const calls: string[] = [];
  const app = await fixture(t, async (input, init) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('/api/data/')) return new Response(null, { status: 204 });
    assert.equal(new Headers(init?.headers).get('cache-control'), 'no-cache');
    return makeResponse(url.endsWith('metars.cache.xml.gz') ? xml('metar', ['KSFO', 'KOAK', 'KMMH'].map(metar))
      : xml('taf', [taf]), start - 40_000);
  }, () => now);
  const pending = app.reports.refresh();
  assert.throws(() => app.reports.read(resourceFor(route)), /unavailable/);
  await Promise.all([pending, app.reports.refresh()]);
  assert.deepEqual(calls.sort(), ['metars', 'tafs'].map(kind => `https://aviationweather.gov/data/cache/${kind}.cache.xml.gz`));
  now += 59_999;
  await app.reports.refresh();
  const response = await app.get(route + ',KOAK,KMMH,KSFO,ZZZZ');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-weather-cache'), 'HIT');
  assert.equal(response.headers.get('x-weather-checked-at'), String(start));
  assert.equal(response.headers.get('x-weather-published-at'), String(start - 40_000));
  assert.equal(response.headers.get('content-encoding'), 'gzip');
  const body = Buffer.from(await response.arrayBuffer());
  assert.equal(response.headers.get('x-weather-sha256'), digest(body));
  assert.deepEqual(JSON.parse(body.toString()).features.map((f: { properties: { id: string } }) => f.properties.id), ['KMMH', 'KOAK', 'KSFO']);
  const tafPath = '/api/weather/tafs.json?ids=KSFO';
  assert.equal((await (await app.get(tafPath)).json() as unknown[]).length, 1);
  assert.deepEqual(await (await app.get(tafPath.replace('KSFO', 'ZZZZ'))).json(), []);
  assert.deepEqual(await (await app.get(route.replace('KSFO', 'ZZZZ'))).json(), { type: 'FeatureCollection', features: [] });
  assert.equal(calls.length, 2);
  await app.close();
  const restarted = await app.restart();
  assert.equal((await restarted.get()).headers.get('x-weather-checked-at'), String(start));
  assert.equal(restarted.reports.status.taf.stationCount, 1);
  assert.equal(calls.length, 2);
  await restarted.get(route + '&hours=2');
  await restarted.get('/api/weather/tafs.json?bbox=36,-123,38,-121');
  assert.equal(calls.length, 4);
  assert.match(calls[2]!, /hours=2/);
  assert.match(calls[3]!, /bbox=/);
});

test('independent rollover retains last good bytes and clocks on error, repeated and regressive publications', async t => {
  let now = start, modified = start, broken = false;
  const app = await fixture(t, async input => String(input).endsWith('metars.cache.xml.gz')
    ? makeResponse(broken ? '<broken/>' : xml('metar', [metar('KSFO')]), modified)
    : makeResponse(xml('taf', [taf]), now), () => now);
  await app.reports.refresh();
  now += 60_000;
  await app.reports.refresh();
  assert.equal(app.reports.status.metar.checkedAt, start);
  assert.equal(app.reports.status.taf.checkedAt, now);
  now += 60_000; modified = now; broken = true;
  await app.reports.refresh();
  assert.match(app.reports.status.metar.error!, /Invalid AWC/);
  assert.equal((await app.get()).headers.get('x-weather-checked-at'), String(start));
  const health = await (await app.get('/api/weather/healthz?format=json')).json() as { readiness: { sources: { metar: { fresh: boolean }; taf: { fresh: boolean } } } };
  assert.equal(health.readiness.sources.metar.fresh, false);
  assert.equal(health.readiness.sources.taf.fresh, true);
  await app.close();
  const restored = await app.restart();
  assert.equal(restored.reports.status.metar.checkedAt, start);
  broken = false;
  await restored.reports.refresh();
  assert.equal(restored.reports.status.metar.checkedAt, now);
  now += 60_000; modified -= 10_000;
  await restored.reports.refresh();
  assert.match(restored.reports.status.metar.error!, /regressed/);
  const selection = restored.reports.read(resourceFor(route))!;
  now = start - 1;
  assert.equal((await restored.get()).status, 503);
  now = start + 120_000 + REPORT_MAX_AGE_MS;
  assert.throws(() => selection.assertFresh(), /unavailable/);
  assert.equal((await restored.get()).status, 503);
  assert.equal(restored.reports.status.metar.ready, false);
});

test('empty, stale, future and undated upstream responses leave the accepted indexes intact', async t => {
  let now = start, round = 0;
  const app = await fixture(t, async input => {
    const isMetar = String(input).includes('metars.cache');
    const text = isMetar ? xml('metar', [metar('KSFO')]) : xml('taf', [taf]);
    if (round === 1) return new Response(null, { status: 204 });
    if (round === 2) return new Response(new Uint8Array(gzipSync(text)));
    if (round === 3) return makeResponse(text, now + 31_000);
    if (round === 4) return makeResponse(text, now - (isMetar ? 2 : 5) * 60_000);
    return makeResponse(text, now);
  }, () => now);
  await app.reports.refresh();
  for (round = 1; round <= 4; round++) {
    now += 60_000;
    await app.reports.refresh();
    for (const status of Object.values(app.reports.status)) {
      assert.ok(status.error);
      assert.equal(status.ready, true);
      assert.equal(status.checkedAt, start);
      assert.equal(status.publishedAt, start);
    }
  }
  now += 60_000;
  await app.reports.refresh();
  assert.equal(app.reports.status.metar.checkedAt, now);
  assert.equal(app.reports.status.taf.error, null);
});

test('backoff and abort do not start station lookups or publish empty batches', async t => {
  let now = start, calls = 0;
  const app = await fixture(t, async () => {
    calls++;
    return new Response(null, { status: 503, headers: { 'Retry-After': '180' } });
  }, () => now);
  await app.reports.refresh();
  const initial = calls;
  assert.ok(app.reports.status.metar.nextAttemptAt >= start + 179_000);
  now += 90_000;
  await app.reports.refresh();
  assert.equal((await app.get()).status, 503);
  assert.equal(calls, initial);
  let notify!: () => void;
  const started = new Promise<void>(resolve => { notify = resolve; });
  const other = await fixture(t, (_input, init) => new Promise<Response>((_resolve, reject) => {
    notify();
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
  }), () => now);
  const task = other.reports.refresh();
  await started;
  await other.close();
  await task;
  assert.equal(other.reports.status.taf.preparing, false);
  assert.equal(other.reports.status.metar.ready, false);
});

const historyRoute = '/info-server/api/weather/station-history.json?id=ksfo';

test('history stores each observed change and same-time correction once, with original clocks across restarts', async t => {
  let now = start, corrected = false, calls = 0;
  const extra = '<temp_c>7.8</temp_c><dewpoint_c>-1.4</dewpoint_c><wind_gust_kt>12</wind_gust_kt>';
  const app = await fixture(t, async input => {
    if (String(input).includes('/api/data/')) return new Response(null, { status: 204 });
    calls++;
    const ob = metar('KSFO').replace('</METAR>', extra + '</METAR>');
    return makeResponse(String(input).endsWith('metars.cache.xml.gz')
      ? xml('metar', [corrected ? ob.replace('A3002', 'A2990 COR') : ob, metar('KOAK')])
      : xml('taf', [corrected ? taf.replace('</TAF>', '<remarks>COR</remarks></TAF>') : taf]), now);
  }, () => now);
  const history = async (instance: Pick<typeof app, 'get'>) => {
    const response = await instance.get(historyRoute);
    assert.equal(response.status, 200);
    const data: unknown = await response.json();
    assert.ok(isStationHistory(data));
    assert.equal(data.station, 'KSFO');
    return data;
  };
  const cold = await history(app);
  assert.deepEqual(cold.observations, []);
  assert.equal(calls, 0);
  await app.reports.refresh();
  now += 60_000;
  await app.reports.refresh();
  const first = await history(app);
  assert.equal(first.observations.length, 1);
  const o = first.observations[0]!;
  assert.equal(o.receivedAt, start);
  assert.equal(o.observedAt, start - 5 * 60_000);
  assert.equal(o.spreadC, 9.2);
  assert.equal(o.direction, 'VRB');
  assert.equal(o.gustKt, 12);
  assert.equal(o.altimeterInHg, 30.02);
  assert.equal(o.ceilingFt, 1200);
  assert.equal(o.visibilityText, '10+');
  assert.equal(first.forecasts.length, 1);
  assert.deepEqual(first.metarCoverage, [{ start, end: now }]);
  now += 4 * 60_000; corrected = true;
  await app.reports.refresh();
  const second = await history(app);
  assert.equal(second.metarCoverage.length, 2);
  assert.deepEqual(second.observations.map(r => r.altimeterInHg), [30.02, 29.90]);
  assert.deepEqual(second.forecasts.map(f => f.receivedAt), [start, now]);
  assert.equal(second.forecasts[1]?.report.revisionType, 'COR');
  assert.equal(second.forecasts[1]?.report.rawTAF, second.forecasts[0]?.report.rawTAF);
  assert.equal(second.forecasts[1]?.report.fcsts[0]?.wspd, null);
  assert.equal(calls, 6);
  await app.close();
  const restored = await app.restart();
  assert.deepEqual(await history(restored), second);
  await restored.reports.refresh();
  assert.deepEqual((await history(restored)).observations, second.observations);
  for (const suffix of ['&hours=24', ',KOAK', '&id=KLAX', '%2F']) assert.equal((await restored.get(historyRoute + suffix)).status, 400);
  now = start + STATION_HISTORY_MS;
  const nextDay = await history(restored);
  assert.equal(nextDay.observations.length, 0);
  assert.equal(nextDay.forecasts.length, 2, 'earlier issues overlapping the day survive');
  now += 6 * 3600_000;
  assert.equal((await history(restored)).forecasts.length, 0);
  assert.equal(calls, 8);
});

test('failed archive storage does not prevent publication of the latest reports', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'zlayer-history-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'station-history-v1.sqlite'));
  const app = await createInfoServer({ directory: dir, now: () => start, spacing: 0, startUpdates: false,
    fetch: async input => makeResponse(String(input).endsWith('metars.cache.xml.gz')
      ? xml('metar', [metar('KSFO')]) : xml('taf', [taf]), start) });
  t.after(() => app.close());
  await app.reports.refresh();
  assert.ok(app.reports.status.metar.ready);
  assert.ok(app.reports.status.metar.historyError);
  assert.ok(app.reports.read(resourceFor(route))!.payload.body.includes('KSFO'));
  await assert.rejects(app.reports.history.read('/api/weather/station-history.json?id=KSFO'), /unavailable/);
});

test('a cold station imports exact 48h XML and walks TAF issues once without changing live collection', async t => {
  let now = start;
  const calls: URL[] = [], body = metar('KSFO');
  const previous = body.replace('17:55', '16:55').replace('1755Z', '1655Z');
  const yesterday = body.replace('21T17:55', '20T17:55').replace('211755Z', '201755Z');
  const report = JSON.parse(parse('taf', xml('taf', [taf])).get('KSFO')!);
  const app = await fixture(t, async input => {
    const url = new URL(String(input));
    if (url.pathname.includes('cache')) return makeResponse(url.pathname.includes('metars')
      ? xml('metar', [body]) : xml('taf', [taf]), now);
    calls.push(url);
    if (url.pathname.endsWith('metar')) return new Response(xml('metar', [body, previous, yesterday]));
    const first = url.searchParams.get('date') === '20261221_1800';
    return Response.json([first ? { ...report, dbPopTime: '2026-12-21T17:40:30Z' } : {
      ...report, issueTime: '2026-12-20T17:00:00Z', validTimeFrom: (start - 24 * 3600_000) / 1000,
      rawTAF: 'TAF KSFO 201700Z 2018/2118 31012KT P6SM BKN020', remarks: ' AMD', fcsts: [],
    }]);
  }, () => now);
  const read = async (instance: Pick<typeof app, 'get'> = app) => {
    const res = await instance.get(historyRoute);
    const h: unknown = await res.json();
    assert.ok(isStationHistory(h));
    return h;
  };
  await app.reports.history.read('/api/weather/station-history.json?id=KSFO', false);
  assert.equal(calls.length, 0);
  await app.reports.refresh();
  const first = await read();
  assert.deepEqual(calls.map(c => c.searchParams.get('ids')), ['KSFO', 'KSFO', 'KSFO']);
  assert.equal(calls[0]?.search, '?ids=KSFO&format=xml&hours=48');
  assert.deepEqual(calls.slice(1).map(c => c.searchParams.get('date')), ['20261221_1800', '20261221_1739']);
  assert.ok(calls.slice(1).every(c => c.searchParams.get('time') === 'issue'));
  assert.deepEqual(first.observations.map(o => o.backfilled), [true, undefined]);
  assert.deepEqual(first.forecasts.map(f => f.report.revisionType), ['AMD', undefined]);
  assert.equal(first.forecasts.at(-1)?.report.dbPopTime, '2026-12-21T17:40:30Z');
  assert.equal(first.forecasts.at(-1)?.receivedAt, start);
  assert.equal(first.backfill?.metar?.status, 'ready');
  assert.deepEqual(first.metarCoverage, [{ start, end: start }]);
  await app.close();
  const restarted = await app.restart();
  assert.deepEqual(await read(restarted), first);
  for (let i = 0; i < 3; i++) {
    now += 120_000;
    await restarted.reports.refresh();
  }
  const live = await read(restarted);
  assert.equal(live.observations.length, 2);
  assert.equal(live.forecasts.length, 2);
  assert.equal(calls.length, 3, 'continuous live coverage extends imported history');
});

test('concurrent readers share imports and can read METAR before all TAF versions finish', async t => {
  const calls: URL[] = [];
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let next!: () => void;
  const started = new Promise<void>(resolve => { next = resolve; });
  const app = await fixture(t, async input => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.pathname.endsWith('metar')) return new Response(xml('metar', [metar('KSFO')]));
    if (url.searchParams.get('date') === '20261221_1800') return Response.json([JSON.parse(parse('taf', xml('taf', [taf])).get('KSFO')!)]);
    next(); await hold;
    return new Response('server error', { status: 500 });
  }, () => start);
  const cold = app.get(historyRoute);
  await started;
  try {
    // The METAR and TAF writes can finish in either order.
    const read = async () => {
      const value: unknown = await (await app.get(historyRoute)).json();
      assert.ok(isStationHistory(value));
      return value;
    };
    let mid = await read();
    for (let i = 0; i < 5 && mid.filling?.includes('metar'); i++) mid = await read();
    assert.deepEqual(mid.filling, ['taf']);
    assert.equal(mid.observations.length, 1);
    assert.equal(mid.forecasts.length, 1);
  } finally { release(); }
  await cold;
  const after: unknown = await (await app.get(historyRoute)).json();
  assert.ok(isStationHistory(after));
  assert.equal(after.backfill?.taf?.status, 'partial');
  assert.equal(after.filling, undefined);
  assert.deepEqual(after.tafCoverage, []);
  assert.equal(calls.length, 3);
});

test('wrong-station imports roll back, empty responses are cached, and failure retries independently', async t => {
  let now = start, calls = 0;
  const app = await fixture(t, async input => {
    calls++;
    if (String(input).includes('/taf?')) return new Response(null, { status: 204 });
    return new Response(xml('metar', now === start ? [metar('KSFO'), metar('KOAK')] : [metar('KSFO')]));
  }, () => now);
  const read = async () => {
    const h: unknown = await (await app.get(historyRoute)).json();
    assert.ok(isStationHistory(h)); return h;
  };
  for (const suffix of [',KOAK', '&hours=1', '&id=KOAK']) assert.equal((await app.get(historyRoute + suffix)).status, 400);
  const failed = await read();
  assert.equal(failed.backfill?.metar?.status, 'failed');
  assert.equal(failed.backfill?.taf?.status, 'ready');
  assert.equal(failed.observations.length, 0);
  assert.deepEqual(await read(), failed);
  assert.equal(calls, 2);
  now += 60_000;
  const ok = await read();
  assert.equal(ok.observations.length, 1);
  assert.equal(ok.backfill?.metar?.status, 'ready');
  assert.equal(calls, 3);
});

test('both AWC unknown-position pairs in one publication leave located stations available', () => {
  const unknown = (id: string, coord: string) => metar(id).replace('37.6', coord).replace('-122.3', coord);
  const reports = parse('metar', xml('metar', [unknown('KUNK', '-99.9900'), unknown('HKGO', '-99.9990'), metar('KPAO')]));
  assert.deepEqual([...reports.keys()], ['KPAO']);
  for (const coord of ['-99.9900', '-99.9990']) {
    const amended = taf.replace('</TAF>', `<latitude>${coord}</latitude><longitude>${coord}</longitude></TAF>`);
    const report = JSON.parse(parse('taf', xml('taf', [amended])).get('KSFO')!);
    assert.equal(report.lat, null);
    assert.equal(report.lon, null);
  }
  assert.throws(() => parse('metar', xml('metar', [metar('KSFO').replace('37.6', '-99.9990')])), /METAR KSFO/);
  assert.throws(() => parse('metar', xml('metar', [unknown('KSFO', '-98')])), /METAR KSFO/);
});

test('XML wind gaps and visibility bounds preserve the observed conditions without borrowing from remarks', () => {
  const source = metar('PAOO').replace('VRB04KT 10SM', 'M1/4SM').replace('10+', '0.25')
    .replace('>VRB<', '>999<').replace('>4<', '>-1<');
  const decode = (text: string) => JSON.parse(parse('metar', xml('metar', [text])).get('PAOO')!).properties;
  const obs = decode(source);
  assert.equal(obs.visib, 'M1/4');
  assert.equal(obs.wdir, null);
  assert.equal(obs.wspd, null);
  assert.equal(decode(source.replace('M1/4SM', '1/4SM RMK M1/4SM')).visib, '0.25');
  assert.equal(decode(source.replace('M1/4SM', 'M1/2SM')).visib, '0.25');
});
