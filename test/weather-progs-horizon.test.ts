import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInfoServer } from '../tools/info-server/server';
import { resourceFor } from '../tools/info-server/weather-resources';
import { isOlderSurfaceCatalog, parseSurfaceCatalog } from '../src/layers/weather-awc/progs/source';
import { surfaceCatalog, surfaceChart } from './fixtures/wpc';
import { coveragePng } from './fixtures/progs-coverage';
import { WEATHER_NOW } from './fixtures/awc-advisories';

test('independently published forecast stops may disappear and return without changing shared source cycles', () => {
  const full = parseSurfaceCatalog(JSON.stringify(surfaceCatalog()), WEATHER_NOW);
  for (let mask = 1; mask < 1 << (full.length - 1); mask++) {
    const reduced = full.filter((_, i) => !i || mask & (1 << (i - 1)));
    assert.equal(isOlderSurfaceCatalog(reduced, full), false);
    assert.equal(isOlderSurfaceCatalog(full, reduced), false);
    const changed = reduced.map((f, i) => i === 1 ? { ...f, referenceTime: f.referenceTime - 3600_000 } : f);
    assert.equal(isOlderSurfaceCatalog(changed, full), true, 'shared validity cannot regress its reference cycle');
  }
});

test('shorter source horizons publish complete advertised families, retain prior artifacts and survive restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'progs-horizon-'));
  let now = WEATHER_NOW, source = surfaceCatalog(), requests = 0;
  const options = { directory, notams: { enabled: false, directory }, now: () => now, startUpdates: false, spacing: 0, fetch: async (input: string | URL | Request) => {
    requests++; const url = String(input);
    if (url.endsWith('/progchart')) return Response.json(source);
    if (url.endsWith('.png')) return new Response(new Uint8Array(coveragePng()), { headers: { 'content-type': 'image/png' } });
    return Response.json(surfaceChart(url.split('/').at(-1)!));
  } };
  let app = await createInfoServer(options);
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const refresh = async () => { app.progs.refresh(); app.coverage.refresh(); await Promise.all([app.progs.close(), app.coverage.close()]); };
  const saved = async (name: string) => {
    const payload = await app.cache.read(resourceFor(`/api/weather/progs/${name}.json`));
    assert.ok(payload, JSON.stringify({ progs: app.progs.status, coverage: app.coverage.status }));
    return JSON.parse(payload.body.toString());
  };
  await refresh();
  const before = await saved('forecast');
  source = { prog: source.prog.filter(c => c.fhr <= 48) };
  now += 360_000; await refresh();
  for (const name of ['forecast', 'coverage']) {
    const catalog = await saved(name);
    assert.equal(catalog.checkedAt, now);
    assert.deepEqual(catalog.frames.map((f: { validTime: number }) => f.validTime), source.prog
      .filter(c => name === 'coverage' || c.fhr > 0).map(c => c.vsecs * 1000));
  }
  assert.equal(app.progs.status.forecast!.error, undefined);
  assert.equal(app.coverage.status.error, undefined);
  assert.ok(await app.cache.check(resourceFor(`/api/weather/progs/${before.frames.at(-1).path}`)), 'previous readers keep their immutable artifact');
  const published = await saved('forecast');
  await app.close(); app = await createInfoServer(options);
  assert.deepEqual(await saved('forecast'), published);
  const reads = requests; await refresh(); assert.equal(requests, reads, 'restore preserves check time and polling deadline');
  source = surfaceCatalog(); now += 360_000; await refresh();
  assert.equal((await saved('forecast')).frames.length, before.frames.length, 'returning distant products recover without a reset');
});

test('captured November horizon contraction advances near-term products without regressing shared cycles', async () => {
  const root = new URL('./fixtures/wpc-horizon-2026-11-11/', import.meta.url);
  const before = parseSurfaceCatalog(await readFile(new URL('before.json', root), 'utf8'), Date.parse('2026-11-10T19:53:50.691Z'));
  const after = parseSurfaceCatalog(await readFile(new URL('after.json', root), 'utf8'), Date.parse('2026-11-11T03:31:00Z'));
  assert.ok(after.at(-1)!.validTime < before.at(-1)!.validTime);
  for (const forecastOnly of [false, true]) {
    const select = (charts: typeof before) => charts.filter(c => !forecastOnly || c.forecastHour > 0);
    assert.equal(isOlderSurfaceCatalog(select(after), select(before)), false);
  }
});
