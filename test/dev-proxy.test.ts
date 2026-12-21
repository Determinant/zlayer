import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProxyOptions } from 'vite';
import { developmentProxy } from '../tools/dev-proxy';

test('weather and NOTAM requests reach the shared server without changing paths or queries', () => {
  const target = process.env.INFO_API_ORIGIN || process.env.WEATHER_API_ORIGIN || 'https://zlayer.fly';
  for (const [prefix, paths] of [
    ['/info-server/', ['/info-server/healthz?format=json', '/info-server/api',
      '/info-server/api/weather/metars.geojson?ids=KSFO', '/info-server/api/notams/tfrs']],
    ['/api/weather/', ['/api/weather/grids/clouds.json', '/api/weather/advisories/gairmet.json',
      '/api/weather/metars.geojson?ids=KHWD&format=geojson']],
    ['/api/notams/', ['/api/notams/healthz', '/api/notams/airports?faaId=OAK&icaoId=KOAK']],
  ] as const) {
    const proxy: ProxyOptions = developmentProxy[prefix];
    assert.equal(proxy.target, target);
    for (const path of paths) assert.equal(proxy.rewrite?.(path) ?? path, path);
  }
});

test('development proxies preserve dated chart asset paths', () => {
  const charts = developmentProxy['/chart-data'];
  assert.equal(charts.target, 'https://charts.tedyin.com');
  assert.equal(charts.rewrite('/chart-data/2026-09-03/mbtiles/manifest.json?revision=1'),
    '/charts/2026-09-03/mbtiles/manifest.json?revision=1');
});

test('the FAA PDF fallback stays restricted to a cycle and single PDF filename', () => {
  const entry = Object.entries(developmentProxy).find(([path]) => path.startsWith('^/faa-procedures/'));
  assert.ok(entry);
  const [pattern, proxy] = entry;
  assert.ok('rewrite' in proxy);
  const path = '/faa-procedures/2609/00195R28L.PDF?revision=1';
  assert.equal(proxy.target, 'https://aeronav.faa.gov');
  assert.ok(new RegExp(pattern).test(path));
  assert.equal(proxy.rewrite(path), '/d-tpp/2609/00195R28L.PDF?revision=1');
  for (const invalid of [
    '/faa-procedures/2609/../secret.PDF', '/faa-procedures/2609/plate.xml',
    '/faa-procedures/2609/sub/plate.PDF', '/faa-procedures/https://example.test/plate.PDF',
  ]) assert.ok(!new RegExp(pattern).test(invalid), invalid);
});
