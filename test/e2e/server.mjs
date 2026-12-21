import { createServer } from 'node:http';
import { register } from 'tsx/esm/api';
register();
import { createHash } from 'node:crypto';
import { readFile, readdir, mkdtemp, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, extname } from 'node:path';
import { build } from 'vite';
import { fixtureFiles } from './fixtures.mjs';
import { publishChartRollover } from './chart-rollover-fixture.mjs';
import { terrainPng } from './terrain-fixture.mjs';
import { createAirspaceFixture } from './airspace-fixture.mjs';

const directory = await mkdtemp(resolve(tmpdir(), 'zlayer-e2e-'));
const port = Number(process.env.ZLAYER_TEST_PORT ?? 4197);
const airspace = createAirspaceFixture();
process.env.VITE_ZLAYERS_CHART_ROOT = '/chart-data';
process.env.VITE_ZLAYERS_CHART_REVISION = 'latest';
process.env.VITE_ZLAYERS_AWC_FEED_URL = '';
process.env.VITE_ZLAYERS_PROGS_FEED_URL = '';
process.env.VITE_ZLAYERS_METAR_URL = '';
process.env.VITE_ZLAYERS_TAF_URL = '';
process.env.ZLAYER_RESET_ADVISORY = 'artcc-2026-10';
// Exercise either app factory with local fixtures, never an inherited live endpoint.
process.env.VITE_ZLAYERS_AWC_GRID_URL = process.env.ZLAYER_TEST_NATIVE_WEATHER === '1' ? '' : '/api/weather/grids/';
process.env.VITE_ZLAYERS_BASEMAP_TILE_URL = `http://127.0.0.1:${port}/basemap.png`;
process.env.VITE_ZLAYERS_BASEMAP_STYLE_URL = '';
process.env.VITE_ZLAYERS_TERRAIN_TILE_URL = `http://127.0.0.1:${port}/terrain/{z}/{x}/{y}.png`;
const benchmark = process.env.ZLAYER_RENDER_BENCHMARK === '1';
// PWA/catalog checks do not need native weather decoding. Full sessions keep it enabled.
const skipWeather = benchmark || process.env.ZLAYER_TEST_SKIP_WEATHER === '1';
const warmWeather = process.env.ZLAYER_TEST_WEATHER_WARMUP !== '0';
const benchmarkPlugins = benchmark ? [(await import('../../tools/rendering-benchmark-plugin.ts')).renderingBenchmark()] : [];
await build({ plugins: benchmarkPlugins, build: { outDir: directory, rolldownOptions: {
  preserveEntrySignatures: 'exports-only',
  input: { regionalTest: resolve('test/e2e/regional-renderer.ts'), lifecycleTest: resolve('test/e2e/lifecycle.html'),
    terrainStorageTest: resolve('test/browser/terrain-storage.ts'),
    downloadMemoryTest: resolve('test/browser/download-memory.ts'),
    identificationTest: resolve('test/browser/identification.html'),
    edgePanelsTest: resolve('test/browser/edge-panels.html'),
    fixesTest: resolve('test/browser/fixes.html'),
    selectionOrderTest: resolve('test/browser/selection-order.html'),
    weatherMapTest: resolve('test/browser/weather-map.html'),
    weatherProgsTest: resolve('test/browser/weather-progs.html'),
    weatherGridTest: resolve('test/browser/weather-grids.html'),
    weatherNativeTest: resolve('test/browser/weather-native.html'),
    obstructionTest: resolve('test/browser/obstructions.html'),
    glideTest: resolve('test/browser/glide.html'),
    routeEditor: resolve('test/browser/routes.html'), routeMap: resolve('test/browser/route-map.html'), terrainTest: resolve('test/browser/terrain.html'),
    ownshipTest: resolve('test/browser/ownship.html'), graphicsTest: resolve('test/browser/graphics.html'),
    ahrsDrums: resolve('test/browser/ahrs-drums.html'), ahrsGeometry: resolve('test/browser/ahrs-geometry.html') },
  output: { entryFileNames: chunk => chunk.name === 'regionalTest' ? 'regional-test.js'
    : chunk.name === 'terrainStorageTest' ? 'assets/terrain-storage-test.js'
    : chunk.name === 'downloadMemoryTest' ? 'assets/download-memory-test.js'
    : chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js' },
} }, logLevel: 'error' });
const fixtures = await fixtureFiles();
const benchmarkFixture = benchmark ? await (await import('../../tools/rendering-benchmark-fixtures.mjs')).renderingBenchmarkFixtures(fixtures) : undefined;
const benchmarkRequests = new Map();
for (const [directory, route] of [['terrain', 'terrain-fixture'], ['terrain-geographic', 'terrain-geographic'],
  ['terrain-geographic-fine', 'terrain-geographic-fine'], ['terrain-surface', 'terrain-surface']]) {
  for (const file of await readdir(new URL(`../fixtures/${directory}/`, import.meta.url))) {
    if (!/\.(json|terrain|dem)$/.test(file)) continue;
    fixtures.set(`/chart-data/${route}/${file}`, {
      body: await readFile(new URL(`../fixtures/${directory}/${file}`, import.meta.url)), type: 'application/octet-stream',
    });
  }
}

const glideFixtureRoot = new URL('../fixtures/glide-delivery-v1/charts/glide/', import.meta.url);
for (const entry of await readdir(glideFixtureRoot, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const file = resolve(entry.parentPath, entry.name), relative = file.slice(new URL(glideFixtureRoot).pathname.length);
  fixtures.set(`/chart-data/glide-fixture/glide/${relative}`, { body: await readFile(file), type: 'application/octet-stream' });
}
const originalFixtures = new Map(fixtures);
const identificationNavaids = JSON.parse(await readFile(new URL('../fixtures/id-navaids.json', import.meta.url), 'utf8'));
const publishedApproaches = JSON.parse(await readFile(new URL('../fixtures/route-approach-published.json', import.meta.url), 'utf8'));
let failUpdatedBook = false;
let failNevadaAirports = false;
let failBrowsingAirports = false;
let disconnected = false;
let awcFixtures;
let awcRequests = 0;
let gridRequests = 0, gridFileRequests = 0, gridFailure = false, gridCorrupt = false;
let gridHeldPath, gridGate, releaseGridGate;
let nativeFileRequests = 0;
let progsRequests = 0, progsFailure = false;
let weather;
let weatherSeeded = false;
async function resetWeather() {
  if (skipWeather) return;
  const { fixtureWeather } = await import('../fixtures/info-server.ts');
  await weather?.close();
  const cacheDirectory = resolve(directory, 'weather-cache');
  const seedDirectory = resolve(directory, 'weather-seed');
  await rm(cacheDirectory, { recursive: true, force: true });
  if (weatherSeeded) await cp(seedDirectory, cacheDirectory, { recursive: true });
  weather = await fixtureWeather(cacheDirectory, { onRaw: () => { nativeFileRequests++; }, advisories: () => awcFixtures });
  if (warmWeather) {
    // Re-publish the fixture's partial catalogs after production restore rejects
    // their intentionally unprepared slices. Saved native samples are reused.
    await weather.warmForecast('clouds', manifest => manifest.frames);
    await weather.warmForecast('icing', manifest => manifest.frames.filter(frame => frame.altitudeFtMsl === 8000));
    await weather.warmForecast('winds', manifest => manifest.frames.filter(frame =>
      frame.heightAglM === 10 || frame.pressureHpa >= 650 || frame.validTime === manifest.runTime + 3600000), true);
    if (!weatherSeeded) {
      // Each reset gets a pristine copy; mutated data cannot leak between tests.
      await weather.warmProgs();
      await weather.warmPressure();
      await weather.warmRadar();
      await cp(cacheDirectory, seedDirectory, { recursive: true });
      weatherSeeded = true;
    }
  }
  if (awcFixtures && !awcFixtures.failure) await weather.warmAdvisories();
  nativeFileRequests = 0;
}
if (!benchmark) await resetWeather();
let appRelease;
let appResetAdvisory;
let failAppInstall = false;
let mismatchedAppHtml = false;
let deferAppActivation = false;
let appInstallGate;
let releaseAppInstall;
let chartArchiveGate;
let releaseChartArchives;
let airportStationsFixture, airportStationReads = 0, airportMetarRequests = [];
const airportWeatherWaiters = new Set();
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm',
  '.html': 'text/html', '.css': 'text/css', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.xml': 'application/xml',
  '.txt': 'text/plain', '.woff2': 'font/woff2', '.woff': 'font/woff' };
const server = createServer(async (request, response) => {
  // The app uses the public Info prefix. Fixtures and request counters
  // use the upstream weather paths. Pass the original URL to the Info server.
  const path = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)
    .replace(/^\/info-server(?=\/api\/weather\/)/, '');
  if (benchmark && path === '/__test/rendering-benchmark') {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ fixture: benchmarkFixture, archives: Object.fromEntries(benchmarkRequests) })); return;
  }
  if (benchmark && path.endsWith('.mbtiles')) benchmarkRequests.set(path, (benchmarkRequests.get(path) ?? 0) + 1);
  if (benchmark && request.method === 'POST' && path === '/__test/rendering-benchmark-connect') {
    disconnected = false; response.end('ok'); return;
  }
  // Station metadata is a small static reference fixture, independent of native weather warmup.
  if (skipWeather && path.startsWith('/api/weather/') && path !== '/api/weather/airport-stations.json') { response.writeHead(503).end(); return; }
  if (disconnected && !path.startsWith('/__test/')) { request.socket.destroy(); return; }
  if (await airspace.handle(request, response, path)) return;
  if (path === '/__test/airport-station-counts') {
    response.end(JSON.stringify({ catalogs: airportStationReads, metars: airportMetarRequests })); return;
  }
  if (airportStationsFixture && ['/api/weather/airport-stations.json', '/api/weather/metars.geojson', '/api/weather/tafs.json'].includes(path)) {
    const catalog = path.endsWith('/airport-stations.json'), metar = path.endsWith('/metars.geojson');
    const ids = new URL(request.url, 'http://localhost').searchParams.get('ids')?.split(',') ?? [];
    if (catalog) airportStationReads++;
    if (metar) airportMetarRequests.push(...ids);
    while (airportStationsFixture && (catalog ? airportStationsFixture.holdCatalog : metar && airportStationsFixture.holdMetars)) {
      await new Promise(resolve => airportWeatherWaiters.add(resolve));
    }
    const fixture = airportStationsFixture;
    if (!fixture || catalog && fixture.failure) { response.writeHead(503, { 'Cache-Control': 'no-store' }).end(); return; }
    if (catalog && fixture.throughInfoServer) { weather.server.emit('request', request, response); return; }
    const body = catalog ? fixture.catalog : metar ? { type: 'FeatureCollection',
      features: fixture.metars.filter(f => ids.includes(f.properties.id)) } : fixture.tafs.filter(f => ids.includes(f.icaoId));
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(body)); return;
  }
  if (path === '/__test/awc-counts') { response.end(JSON.stringify({ requests: awcRequests, grids: gridRequests, gridFiles: gridFileRequests, nativeFiles: nativeFileRequests, progs: progsRequests })); return; }
  if (path.startsWith('/api/weather/radar/')) { weather.server.emit('request', request, response); return; }
  if (path.startsWith('/api/weather/progs/')) {
    if (/\/(analysis|forecast)\.json$/.test(path)) progsRequests++;
    if (progsFailure) { response.writeHead(503, { 'Cache-Control': 'no-store' }).end(); return; }
    weather.server.emit('request', request, response); return;
  }
  if (path.startsWith('/api/weather/advisories/')) {
    awcRequests++;
    if (!awcFixtures || awcFixtures.failure) { response.writeHead(503).end(); return; }
    weather.server.emit('request', request, response); return;
  }
  if (path.startsWith('/api/weather/grids/')) {
    gridRequests++;
    if (path.endsWith('.gz')) gridFileRequests++;
    if (path === gridHeldPath) await gridGate;
    const file = fixtures.get(path);
    if (!file && !gridFailure) { weather.server.emit('request', request, response); return; }
    if (gridFailure || !file) { response.writeHead(gridFailure ? 503 : 404, { 'Cache-Control': 'no-store' }).end(); return; }
    const body = gridCorrupt && path.endsWith('.gz') ? Buffer.alloc(file.body.length) : file.body;
    response.writeHead(200, { 'Content-Type': file.type, 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    response.end(body); return;
  }
  if (path === '/chart-data/download-memory/archive.mbtiles') {
    const size = 20 * 1024 * 1024, chunk = Buffer.alloc(256 * 1024);
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size });
    if (request.method !== 'HEAD') for (let offset = 0; offset < size; offset += chunk.length) {
      if (!response.write(chunk)) await new Promise(resolve => response.once('drain', resolve));
    }
    response.end(); return;
  }
  const terrain = /^\/terrain\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(path);
  if (terrain) {
    response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=3600' });
    response.end(terrainPng(...terrain.slice(1).map(Number))); return;
  }
  // Mutate the actual origin: browser request routing can bypass service-worker requests.
  if (request.method === 'POST' && path.startsWith('/__test/')) {
    if (path === '/__test/reset') {
      airspace.reset();
      fixtures.clear(); for (const [key, value] of originalFixtures) fixtures.set(key, value);
      failUpdatedBook = false;
      failNevadaAirports = false;
      failBrowsingAirports = false;
      disconnected = false;
      airportStationsFixture = undefined; airportStationReads = 0; airportMetarRequests = [];
      for (const release of airportWeatherWaiters) release(); airportWeatherWaiters.clear();
      awcFixtures = undefined; awcRequests = 0;
      progsRequests = 0; progsFailure = false;
      await resetWeather();
      gridRequests = gridFileRequests = 0; gridFailure = gridCorrupt = false;
      nativeFileRequests = 0;
      releaseGridGate?.(); gridHeldPath = gridGate = releaseGridGate = undefined;
      appRelease = undefined;
      appResetAdvisory = undefined;
      failAppInstall = false;
      mismatchedAppHtml = false;
      deferAppActivation = false;
      releaseAppInstall?.();
      appInstallGate = releaseAppInstall = undefined;
      releaseChartArchives?.();
      chartArchiveGate = releaseChartArchives = undefined;
    } else if (path === '/__test/airport-stations') {
      let body = ''; for await (const chunk of request) body += chunk;
      airportStationsFixture = { ...airportStationsFixture, ...JSON.parse(body) };
      for (const release of airportWeatherWaiters) release(); airportWeatherWaiters.clear();
    } else if (path === '/__test/glide-packages') {
      for (const [key, value] of originalFixtures) if (key.startsWith('/chart-data/glide-fixture/glide/')) {
        fixtures.set(key.replace('/glide-fixture/glide/', '/glide/'), value);
      }
    } else if (path === '/__test/available-cycles') {
      let body = ''; for await (const chunk of request) body += chunk;
      const { cycles } = JSON.parse(body);
      fixtures.set('/chart-data/cycles.json', { type: 'application/json',
        body: Buffer.from(JSON.stringify({ schemaVersion: 1, cycles })) });
    } else if (path === '/__test/chart-rollover') {
      let body = ''; for await (const chunk of request) body += chunk;
      publishChartRollover(fixtures, originalFixtures, JSON.parse(body));
    } else if (path === '/__test/progs') {
      let body = ''; for await (const chunk of request) body += chunk;
      progsFailure = !!JSON.parse(body).failure;
    } else if (path === '/__test/awc-grids') {
      let body = ''; for await (const chunk of request) body += chunk;
      const data = JSON.parse(body);
      gridFailure = !!data.failure; gridCorrupt = !!data.corrupt;
      if (data.releaseFrame || data.holdFrame) {
        releaseGridGate?.(); gridHeldPath = gridGate = releaseGridGate = undefined;
        if (data.holdFrame) {
          gridHeldPath = `/api/weather/grids/${data.holdFrame}`;
          gridGate = new Promise(resolve => { releaseGridGate = resolve; });
        }
      }
      for (const item of data.products ?? []) {
        fixtures.set(`/api/weather/grids/${item.manifest.product}.json`, { type: 'application/json', body: Buffer.from(JSON.stringify(item.manifest)) });
        for (const [path, encoded] of Object.entries(item.files)) fixtures.set(`/api/weather/grids/${path}`, { type: 'application/octet-stream', body: Buffer.from(encoded, 'base64') });
      }
    } else if (path === '/__test/awc') {
      let body = '';
      for await (const chunk of request) body += chunk;
      awcFixtures = JSON.parse(body);
      await resetWeather();
    } else if (path === '/__test/hold-chart-archives') {
      chartArchiveGate = new Promise(resolve => { releaseChartArchives = resolve; });
    } else if (path === '/__test/allow-chart-archives') {
      releaseChartArchives?.();
      chartArchiveGate = releaseChartArchives = undefined;
    } else if (['/__test/app-update', '/__test/reset-advisory-update', '/__test/fail-app-update', '/__test/hold-app-update', '/__test/mismatched-app-update', '/__test/waiting-app-update'].includes(path)) {
      appRelease = '2222222222222222';
      appResetAdvisory = path === '/__test/reset-advisory-update' ? 'test-next-format' : undefined;
      failAppInstall = path === '/__test/fail-app-update';
      mismatchedAppHtml = path === '/__test/mismatched-app-update';
      deferAppActivation = path === '/__test/waiting-app-update';
      if (path === '/__test/hold-app-update') appInstallGate = new Promise(resolve => { releaseAppInstall = resolve; });
    } else if (path === '/__test/allow-app-update') {
      failAppInstall = false;
      mismatchedAppHtml = false;
      deferAppActivation = false;
      releaseAppInstall?.();
      appInstallGate = releaseAppInstall = undefined;
    } else if (path === '/__test/id-navaids-legacy' || path === '/__test/id-navaids-current') {
      const root = '/chart-data/2026-09-03/nav';
      const legacy = path.endsWith('-legacy');
      const data = structuredClone(identificationNavaids);
      if (legacy) for (const feature of data.features) delete feature.properties.stationDeclinationDeg;
      const manifest = JSON.parse(originalFixtures.get(`${root}/manifest.json`).body);
      manifest.generatedAt = legacy ? '2026-09-02T00:00:00Z' : data.fixtureSource.generatedAt;
      manifest.products.find(product => product.id === 'navaids').count = data.features.length;
      fixtures.set(`${root}/manifest.json`, { type: 'application/json', body: Buffer.from(JSON.stringify(manifest)) });
      fixtures.set(`${root}/navaids.geojson`, { type: 'application/geo+json', body: Buffer.from(JSON.stringify(data)) });
    } else if (path === '/__test/published-approaches' || path === '/__test/published-approaches-missing-final-fix') {
      const root = '/chart-data/2026-09-03';
      const setJson = (path, value) => fixtures.set(path, { type: 'application/json', body: Buffer.from(JSON.stringify(value)) });
      const navigation = JSON.parse(originalFixtures.get(`${root}/nav/airports.geojson`).body);
      navigation.features.push({ type: 'Feature', id: 'airport:KSNS', geometry: { type: 'Point', coordinates: [-121.606, 36.663] },
        properties: { ident: 'KSNS', icaoId: 'KSNS', faaId: 'SNS', name: 'SALINAS MUNI', state: 'CA', kind: 'landing-facility', facilityType: 'AIRPORT', use: 'PUBLIC' } });
      setJson(`${root}/nav/airports.geojson`, navigation);
      const manifest = JSON.parse(originalFixtures.get(`${root}/nav/manifest.json`).body);
      manifest.generatedAt = publishedApproaches.source.generatedAt;
      manifest.products.find(product => product.id === 'airports').count = navigation.features.length;
      manifest.products.push({ id: 'terminal-procedures', file: 'terminal-procedures.json', count: 0 });
      setJson(`${root}/nav/manifest.json`, manifest);
      const terminal = structuredClone(publishedApproaches.terminal);
      if (path.endsWith('-missing-final-fix')) {
        const procedure = terminal.approaches.procedures.find(procedure => procedure.id === 'KSNS:I31');
        delete procedure.final.find(leg => leg.fix?.ident === 'RW31').fix;
      }
      setJson(`${root}/nav/terminal-procedures.json`, terminal);
      const catalog = JSON.parse(originalFixtures.get(`${root}/tpp/catalog.json`).body);
      const airport = structuredClone(publishedApproaches.airports.find(airport => airport.id === 'KSNS'));
      // Real published titles and IDs, with the small local test book replacing the PDF volume.
      for (const procedure of airport.procedures) procedure.volumeTarget.pageIndex = 0;
      catalog.airports.push(airport);
      catalog.volumes[0].resolvedTargetCount += airport.procedures.length;
      catalog.generatedAt = publishedApproaches.source.generatedAt;
      setJson(`${root}/tpp/catalog.json`, catalog);
      const tpp = JSON.parse(originalFixtures.get(`${root}/tpp/manifest.json`).body);
      Object.assign(tpp, { generatedAt: catalog.generatedAt, airportCount: catalog.airports.length,
        procedureCount: catalog.airports.reduce((sum, airport) => sum + airport.procedures.length, 0) });
      setJson(`${root}/tpp/manifest.json`, tpp);
    } else if (path === '/__test/add-chart-family' || path === '/__test/add-ifr-charts' || path === '/__test/invalid-chart-feed') {
      for (const [url, file] of originalFixtures) {
        if (!url.endsWith('/mbtiles/manifest.json')) continue;
        const manifest = JSON.parse(file.body);
        if (path.endsWith('invalid-chart-feed')) manifest.charts[0].sha256 = 'invalid';
        else for (const kind of path.endsWith('add-ifr-charts') ? ['ifr-low', 'ifr-high'] : ['future-chart']) {
          const original = manifest.archives[0];
          const id = original.id.replace(original.kind, kind);
          manifest.charts.push({ ...manifest.charts[0], kind, id: `${kind}-test`, file: `${kind}-test.mbtiles` });
          manifest.archives.push({ ...original, kind, id, file: `${id}-${original.sha256}.mbtiles` });
          for (const region of manifest.regions) if (region.archiveIds.includes(original.id)) region.archiveIds.push(id);
          const root = url.slice(0, url.lastIndexOf('/'));
          fixtures.set(`${root}/${id}-${original.sha256}.mbtiles`, originalFixtures.get(`${root}/${original.file}`));
        }
        fixtures.set(url, { type: 'application/json', body: Buffer.from(JSON.stringify(manifest)) });
      }
    } else if (path === '/__test/legacy-latest-charts') {
      const root = '/chart-data/2026-09-03/mbtiles';
      const { effectiveDate, generatedAt, charts } = JSON.parse(originalFixtures.get(`${root}/manifest.json`).body);
      fixtures.delete(`${root}/manifest.json`);
      fixtures.set(`${root}/chart-manifest.json`, { type: 'application/json',
        body: Buffer.from(JSON.stringify({ schemaVersion: 1, effectiveDate, generatedAt, charts })) });
    } else if (path === '/__test/update-supplement') {
      const url = '/chart-data/2026-09-03/cs/catalog.json';
      const catalog = JSON.parse(originalFixtures.get(url).body);
      const body = Buffer.concat([originalFixtures.get('/chart-data/2026-09-03/cs/book.pdf').body, Buffer.from('\n')]);
      catalog.generatedAt = '2026-09-17T00:00:00Z';
      Object.assign(catalog.volumes[0], { url: '../updated-book.pdf', byteLength: body.length,
        sha256: createHash('sha256').update(body).digest('hex') });
      fixtures.set(url, { body: Buffer.from(JSON.stringify(catalog)), type: 'application/json' });
      fixtures.set('/chart-data/2026-09-03/updated-book.pdf', { body, type: 'application/pdf' });
      failUpdatedBook = true;
    } else if (path === '/__test/replace-navigation') {
      const url = '/chart-data/2026-09-03/nav/airports.geojson';
      const data = JSON.parse(originalFixtures.get(url).body);
      data.features[0].properties.name = 'REPLACEMENT AIRPORT';
      fixtures.set(url, { body: Buffer.from(JSON.stringify(data)), type: 'application/json' });
    } else if (path === '/__test/replace-tpp-metadata') {
      const url = '/chart-data/2026-09-03/tpp/catalog.json';
      const catalog = JSON.parse(originalFixtures.get(url).body);
      catalog.volumes = catalog.volumes.map(volume => ({ ...volume, url: '../replacement.pdf', sha256: 'c'.repeat(64) }));
      fixtures.set(url, { body: Buffer.from(JSON.stringify(catalog)), type: 'application/json' });
    } else if (path === '/__test/disconnect') disconnected = true;
    else if (path === '/__test/fail-browsing-airports') failBrowsingAirports = true;
    else if (path === '/__test/allow-updated-book') failUpdatedBook = false;
    else if (path === '/__test/fail-nevada-airports') failNevadaAirports = true;
    else if (path === '/__test/allow-nevada-airports') failNevadaAirports = false;
    else { response.writeHead(404).end(); return; }
    response.end('ok'); return;
  }
  if (failUpdatedBook && path.endsWith('/updated-book.pdf')) { response.writeHead(503).end(); return; }
  if (failAppInstall && path === '/icon.svg') { response.writeHead(503).end(); return; }
  if (appInstallGate && path === '/icon.svg') await appInstallGate;
  if (chartArchiveGate && path.endsWith('.mbtiles')) await chartArchiveGate;
  if (failNevadaAirports && path === '/chart-data/2026-08-06/nav/airports.geojson') { response.writeHead(503).end(); return; }
  if (failBrowsingAirports && path === '/chart-data/2026-09-03/nav/airports.geojson') { response.writeHead(503).end(); return; }
  const fixture = fixtures.get(path);
  // Mirror the static host's directory redirect and index handling.
  if (path === '/about') { response.writeHead(308, { location: '/about/' }).end(); return; }
  try {
    const file = resolve(directory, `.${path.endsWith('/') ? `${path}index.html` : path}`);
    if (!file.startsWith(`${directory}/`)) { response.writeHead(403).end(); return; }
    let body = fixture?.body ?? await readFile(file);
    if (appRelease && (path === '/' || path === '/index.html' || path === '/sw.js')) {
      const html = await readFile(resolve(directory, 'index.html'), 'utf8');
      const originalRelease = /name="zlayer-release" content="([a-f0-9]{16})"/.exec(html)[1];
      const originalVersion = /name="zlayer-version" content="([^"]+)"/.exec(html)[1];
      const nextRelease = mismatchedAppHtml && path !== '/sw.js' ? '3333333333333333' : appRelease;
      const nextVersion = originalVersion.replace(/\.b[a-f0-9]{8}$/, `.b${nextRelease.slice(0, 8)}`);
      body = Buffer.from(body.toString().replaceAll(originalVersion, nextVersion).replaceAll(originalRelease, nextRelease));
      if (appResetAdvisory) body = Buffer.from(body.toString().replaceAll('artcc-2026-10', appResetAdvisory));
      if (deferAppActivation && path === '/sw.js') {
        // Lose the automatic install-time activation request. Recovery must find
        // the real waiting worker, without weakening complete-shell validation.
        body = Buffer.concat([Buffer.from(`const skip = self.skipWaiting.bind(self); let attempts = 0;
          self.skipWaiting = () => ++attempts === 1 ? Promise.resolve() : skip();\n`), body]);
      }
    }
    response.writeHead(200, { 'content-type': fixture?.type ?? types[extname(file)] ?? 'application/octet-stream',
      'content-length': body.length, 'cache-control': 'no-store', 'service-worker-allowed': '/' });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch {
    // A body keeps missing-page navigation on the server's HTTP response instead
    // of Chromium replacing an empty 404 with its internal error document.
    response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
});
server.listen(port, '127.0.0.1', () => { process.send?.('ready'); });
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
  server.close();
  server.closeAllConnections();
  void Promise.resolve(weather?.close()).then(() => rm(directory, { recursive: true, force: true })).finally(() => process.exit());
});
