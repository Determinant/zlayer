import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { AIRPORT_STATIONS_REFRESH_MS, AIRPORT_STATIONS_SOURCE, isAirportStations, isGeoPointFeature } from '@zlayer/contracts';
import { searchNavigation } from '@zlayer/domain';
import source from './fixtures/airport-stations.json';
import bayAreaSource from './fixtures/nearby-weather-stations-2026-12-15.json';
import { readAirportStations } from '../tools/info-server/airport-stations';
import { createInfoServer } from '../tools/info-server/server';
import { AirportStationClient, stationAirports, withStationAirports } from '../src/layers/navdata/data/airport-stations';
import { hasAirportPlates } from '../src/layers/plates/data';
import { nearbyStations } from '../src/layers/metar-taf/nearby-stations';

const now = Date.parse('2026-11-25T01:00:00Z'), published = Date.parse('2026-11-25T00:15:06Z');
const raw = (value: unknown = source) => gzipSync(JSON.stringify(value));
const snapshot = () => readAirportStations(raw(), published, now);

test('captured KPAO service references select separate fixed METAR/TAF lists without any weather reports', async () => {
  const catalog = await readAirportStations(raw(bayAreaSource), now, now);
  const stations = [...catalog.stations, ...catalog.usStations!];
  assert.deepEqual(nearbyStations([-122.115, 37.461], stations, 'METAR', 'KPAO').map(s => s.stationId),
    ['KPAO', 'KNUQ', 'KSQL', 'KSJC', 'KHWD']);
  assert.deepEqual(nearbyStations([-122.115, 37.461], stations, 'TAF', 'KPAO').map(s => s.stationId),
    ['KSJC', 'KSFO', 'KOAK', 'KHAF', 'KLVK']);
});

test('captured AWC stations preserve international map references and US report references, excluding unlocated stations', async () => {
  const value = await snapshot();
  assert.ok(isAirportStations(value));
  assert.deepEqual(value.stations.map(s => s.id), ['CYVR', 'EGLL', 'EHAM', 'ZSPD', 'ZUUU']);
  assert.deepEqual(value.usStations?.map(s => s.id), ['KSFO']);
  assert.deepEqual(value.unlocated, ['HERT', 'MMGA']);
  const chengdu = value.stations.find(s => s.id === 'ZUUU')!;
  assert.deepEqual(chengdu.coordinates, [103.95, 30.576]);
  assert.equal(chengdu.name, 'Chengdu/Shuangliu Intl'); assert.equal(chengdu.elevationM, 494);
  assert.equal(chengdu.metar, true); assert.equal(chengdu.taf, true);
  assert.equal(value.stations.find(s => s.id === 'EHAM')!.elevationM, -2);
  await assert.rejects(readAirportStations(raw([...source, source.find(s => s.icaoId === 'ZUUU')]), published, now), /Duplicate/);
  await assert.rejects(readAirportStations(raw({ stations: source }), published, now), /collection/);
  await assert.rejects(readAirportStations(raw([...source, {}]), published, now), /record/);
  await assert.rejects(readAirportStations(Buffer.from('not gzip'), published, now));
  await assert.rejects(readAirportStations(gzipSync(' '.repeat(8 * 1024 * 1024 + 1)), published, now));
  for (const mutate of [
    (v: typeof value) => { v.stations[0]!.coordinates[1] = -99.99; },
    (v: typeof value) => { v.stations[0]!.country = 'US'; },
    (v: typeof value) => { v.usStations![0]!.country = 'CA'; },
    (v: typeof value) => { v.usStations!.push(v.usStations![0]!); },
    (v: typeof value) => { v.stations.push(v.stations[0]!); },
    (v: typeof value) => { v.unlocated.push(v.stations[0]!.id); },
    (v: typeof value) => { v.publishedAt = v.checkedAt + 60_001; },
    (v: typeof value) => { v.stations[0]!.metar = v.stations[0]!.taf = false; },
  ]) { const bad = structuredClone(value); mutate(bad); assert.equal(isAirportStations(bad), false); }
  const legacy = { ...value }; delete legacy.usStations;
  assert.ok(isAirportStations(legacy), 'saved international-only catalogs remain readable');
});

test('global map/search references retain FAA matches and cannot claim FAA editions or facilities', async () => {
  const catalog = await snapshot(), stations = stationAirports(catalog);
  assert.equal(stations.features.some(f => f.properties.icaoId === 'KSFO'), false, 'US weather references do not replace FAA map features');
  assert.ok(stations.features.every(isGeoPointFeature));
  const cyvr = stations.features.find(f => f.properties.icaoId === 'CYVR')!;
  const faa = { ...cyvr, id: 'airport:FAA:CYVR', properties: { kind: 'airport', icaoId: 'CYVR', dataSourceKey: 'faa-cycle', towered: true } };
  const primary = { ...stations, features: [faa], meta: { ...stations.meta, returned: 1 } };
  const combined = withStationAirports(primary, stations)!;
  assert.equal(withStationAirports(primary, stations), combined, 'independent consumers share the same immutable merge');
  const replacement = { ...stations, features: stations.features.filter(f => f !== cyvr) };
  assert.notEqual(withStationAirports(primary, replacement), combined, 'replacement station catalogs invalidate the merge');
  const nextEdition = { ...primary, meta: { ...primary.meta, revision: '2026-12-01' } };
  assert.notEqual(withStationAirports(nextEdition, stations), combined, 'replacement FAA editions invalidate the merge');
  assert.equal(combined.features.length, stations.features.length);
  assert.equal(combined.features[0], faa); assert.equal(combined.features.filter(f => f.properties.icaoId === 'CYVR').length, 1);
  assert.equal(withStationAirports(primary, undefined), primary);
  assert.equal(withStationAirports(undefined, stations), stations);
  const result = searchNavigation([combined], 'zuuu')[0]!.feature;
  assert.equal(result.properties.referenceSource, 'awc-station');
  assert.equal(result.properties.dataRevision, '2026-11-25');
  assert.equal(result.properties.facilityType, undefined); assert.equal(result.properties.runways, undefined);
  assert.equal(result.properties.towered, undefined); assert.equal(result.properties.use, undefined);
  assert.equal(result.properties.elevationFt, 1621);
  assert.equal(hasAirportPlates(result), false); assert.equal(hasAirportPlates(faa), true);
  assert.equal(searchNavigation([combined], 'Chengdu')[0]!.feature, result);
});

test('a fresh legacy international catalog refreshes to obtain US weather references', async t => {
  const complete = await snapshot(), legacy = { ...complete }; delete legacy.usStations;
  let saved = JSON.stringify(legacy), reads = 0;
  const client = new AirportStationClient({ key: 'test', read: () => saved, write: value => { saved = value; } }, '/stations', () => now);
  t.mock.method(globalThis, 'fetch', async () => { reads++; return Response.json(complete); });
  assert.equal(client.restore()?.usStations, undefined);
  assert.deepEqual((await client.refresh(new AbortController().signal)).usStations, complete.usStations);
  assert.equal(reads, 1);
});

test('station gateway coalesces acquisition, reuses its six-hour cache across restart, and recovers without replacing good data on failure', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'zlayer-stations-')); t.after(() => rm(directory, { recursive: true, force: true }));
  let time = now, reads = 0, invalid = false, future = false, oversized = false;
  const options = { directory, startUpdates: false, spacing: 0, now: () => time, fetch: async (url: string | URL | Request) => {
    assert.equal(String(url), AIRPORT_STATIONS_SOURCE); reads++;
    return new Response(Uint8Array.from(invalid ? Buffer.from('bad gzip') : raw()), { headers: {
      'last-modified': new Date(future ? time + 120_000 : published).toUTCString(),
      ...(oversized ? { 'content-length': String(2 * 1024 * 1024 + 1) } : {}),
    } });
  } };
  const open = async () => {
    const app = await createInfoServer(options); t.after(() => app.close());
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}/api/weather/airport-stations.json`;
    return { app, url };
  };
  const first = await open();
  const publicUrl = first.url.replace('/api/weather/', '/info-server/api/weather/');
  const responses = await Promise.all([first.url, publicUrl, first.url, publicUrl].map(url => fetch(url)));
  for (const response of responses) { assert.equal(response.status, 200); assert.ok(isAirportStations(await response.json())); }
  assert.equal(reads, 1);
  assert.equal((await fetch(first.url + '?ids=ZUUU')).status, 400);
  assert.equal((await fetch(first.url, { headers: { range: 'bytes=0-20' } })).status, 400);
  await first.app.close();
  const next = await open();
  assert.equal((await fetch(next.url)).status, 200); assert.equal(reads, 1, 'restart restores the transformed catalog');
  time += AIRPORT_STATIONS_REFRESH_MS + 1; invalid = true;
  assert.equal((await fetch(next.url)).status, 502); assert.equal(reads, 2);
  time += 31_000; invalid = false;
  const repaired = await fetch(next.url);
  assert.equal(repaired.status, 200); assert.equal(reads, 3);
  const value = await repaired.json(); assert.ok(isAirportStations(value)); assert.equal(value.checkedAt, time);
  time += AIRPORT_STATIONS_REFRESH_MS + 1; future = true;
  assert.equal((await fetch(next.url)).status, 502, 'future publication cannot replace the retained catalog');
  time += 31_000; future = false; oversized = true;
  assert.equal((await fetch(next.url)).status, 502, 'compressed input is bounded before decompression');
  time += 31_000; oversized = false;
  assert.equal((await fetch(next.url)).status, 200, 'rejected sources do not poison recovery');
});

test('station client restores offline, shares unchanged metadata, survives denied storage, and rejects stale or future replacements', async t => {
  let time = now, reads = 0, saved: string | null = null, denied = false, value = await snapshot();
  const storage = { key: 'test-stations', read: () => saved, write: (text: string) => { if (denied) throw new Error('denied'); saved = text; } };
  t.mock.method(globalThis, 'fetch', async () => { reads++; return Response.json(value); });
  const client = new AirportStationClient(storage, '/stations', () => time), signal = new AbortController().signal;
  assert.equal(client.restore(), undefined);
  const first = await client.refresh(signal); assert.equal(reads, 1);
  assert.equal(await client.refresh(signal), first); assert.equal(reads, 1);
  const reopened = new AirportStationClient(storage, '/stations', () => time);
  assert.deepEqual(reopened.restore(), first); await reopened.refresh(signal); assert.equal(reads, 1);
  time += AIRPORT_STATIONS_REFRESH_MS + 1; denied = true; value = { ...value, checkedAt: time };
  assert.equal((await client.refresh(signal)).checkedAt, time, 'valid live metadata survives optional storage denial');
  time += AIRPORT_STATIONS_REFRESH_MS + 1; value = { ...value, checkedAt: time, publishedAt: published - 86400_000 };
  await assert.rejects(client.refresh(signal), /older/);
  value = { ...value, checkedAt: time + 120_000, publishedAt: time + 120_000 };
  await assert.rejects(client.refresh(signal), /Future/);
  value = { ...await snapshot(), checkedAt: now }; time = now - 1;
  assert.equal((await reopened.refresh(signal)).checkedAt, now, 'clock rollback does not suppress a new source check');
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(client.refresh(aborted.signal), /abort/i);
  saved = ' '.repeat(2 * 1024 * 1024 + 1);
  assert.equal(new AirportStationClient(storage).restore(), undefined);
});
