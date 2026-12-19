import { test, expect, type Page } from '@playwright/test';
import { WEATHER_NOW } from '../fixtures/awc-advisories';
import { FORECAST_REQUESTS, RAW_WEATHER_REQUESTS } from './weather-requests';

const point = (altitudeFt: number, lon = -100, hours = 0) => ({
  coordinate: [lon, 38] as [number, number], altitudeFt, time: WEATHER_NOW + hours * 3600_000,
});
const sample = (page: Page, ...points: ReturnType<typeof point>[]) => page.evaluate(batch => window.nativeWeather.routeWinds(batch), points);

// Rotate fixture m/s at the test longitude. Allow for the nearest native
// cell's Lambert convergence and the source's 0.1 kt quantization.
function expectWind(sample: { eastKt: number; northKt: number } | null, u: number, v: number, lon = -100) {
  const angle = Math.sin(38.5 * Math.PI / 180) * (lon + 97.5) * Math.PI / 180;
  const east = (u * Math.cos(angle) + v * Math.sin(angle)) * 1.94384;
  const north = (-u * Math.sin(angle) + v * Math.cos(angle)) * 1.94384;
  expect(sample).not.toBeNull();
  expect(Math.abs(sample!.eastKt - east)).toBeLessThan(.1);
  expect(Math.abs(sample!.northKt - north)).toBeLessThan(.1);
}

async function open(page: Page) {
  await page.request.post('/__test/reset');
  await page.context().route(RAW_WEATHER_REQUESTS, route => route.abort());
  await page.clock.install({ time: WEATHER_NOW });
  const downloads: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/weather/grids/')) downloads.push(request.url()); });
  await page.goto('/test/browser/weather-native.html');
  return downloads;
}

test('regional inputs follow each station’s time bracket and skip uncovered terrain', async ({ page }) => {
  const downloads = await open(page);
  const late = point(6500, -110, 24);
  expect((await sample(page, late)).samples).toEqual([null]);
  expect(downloads.map(url => url.split('/').pop())).toEqual(['winds.json']);

  // WEATHER_NOW is F01. At 38°N the west and east stations fall in tiles 44 and 46.
  const pairs = () => new Set(downloads.flatMap(url => {
    const match = /-(\d+)-(terrain|p\d+)-\w+\.zwb\/(\d+)\.gz$/.exec(url);
    return match ? [`${match[2] === 'terrain' ? 'terrain' : match[1]}/${match[3]}`] : [];
  }));
  const { samples } = await sample(page, point(6500), late, point(6500, -90, 2.5));
  expectWind(samples[0]!, 10, 5);
  expect(samples[1]).toBeNull();
  expectWind(samples[2]!, -10, 5, -90); // halfway between calm F03 and F04 (-20, 10)
  expect(pairs()).toEqual(new Set(['terrain/44', 'terrain/46', '1/44', '3/46', '4/46']));
  // Same geometry, revised ETAs. A warm hour must still load its newly required tile.
  const revised = await sample(page, point(6500, -100, 2), late, point(6500, -90));
  expectWind(revised.samples[0]!, 0, 0);
  expect(revised.samples[1]).toBeNull();
  expectWind(revised.samples[2]!, 10, 5, -90);
  expect(pairs()).toEqual(new Set(['terrain/44', 'terrain/46', '1/44', '3/46', '4/46', '3/44', '1/46']));
});

for (const first of ['route', 'map', 'concurrent'] as const) test(`${first} wind demand shares catalog and pressure downloads with the other consumer`, async ({ page }) => {
  test.setTimeout(120_000);
  const downloads = await open(page);
  const route = () => sample(page, point(5940), point(6500), point(100));
  const map = () => page.evaluate(() => window.nativeWeather.wind(6500, true));
  if (first === 'route') {
    await route();
    expect(downloads.some(url => /\.zwb\/\d+\.gz$/.test(url))).toBe(true);
    expect(downloads.some(url => /\.(zwp|zwt)\.gz$/.test(url)), 'cold route demand uses regional inputs').toBe(false);
    await map();
  } else if (first === 'map') {
    await map(); await route();
    expect(downloads.some(url => /\.zwb\//.test(url)), 'saved map planes satisfy this route without acquiring another delivery view').toBe(false);
  }
  else {
    const [winds, slice] = await Promise.all([route(), map()]);
    expect(winds.samples[0]).not.toBeNull();
    expect(winds.samples[1]).not.toBeNull();
    expect(winds.samples[2]).toBeNull();
    expect(winds.samples[1]!.eastKt).toBeCloseTo(slice.values[1]!, 1);
    expect(winds.samples[1]!.northKt).toBeCloseTo(slice.values[2]!, 1);
  }
  const acquired = downloads.length;
  await Promise.all([route(), map()]);
  expect(downloads.length).toBe(acquired);
  expect(downloads.filter(url => url.endsWith('/winds.json'))).toHaveLength(1);
  expect(downloads.length).toBeGreaterThan(2);
  expect(new Set(downloads).size, 'each immutable forecast input downloads only once').toBe(downloads.length);
});

for (const regional of [true, false]) test(`${regional ? 'regional' : 'legacy pressure-only'} route winds preserve vectors, mask terrain, reuse inputs and reopen offline`, async ({ page, context, request }) => {
  test.setTimeout(180_000);
  if (!regional) await context.route('**/api/weather/grids/winds.json', async route => {
    const response = await route.fetch();
    const { windBlocks: _blocks, surfaceFrames: _surface, ...catalog } = await response.json();
    await route.fulfill({ response, json: catalog });
  });
  const downloads = await open(page);
  const route = (height = 6500) => sample(page, point(5940), point(height), point(4940), point(4930), point(100));
  const first = await route();
  expect(first.samples).toHaveLength(5);
  expect(first.samples[4]).toBeNull();
  for (const wind of first.samples.slice(0, 2)) expectWind(wind, 10, 5);
  // Above the 1,500 m terrain but below the first pressure wind (4,950 ft).
  for (const wind of first.samples.slice(2, 4)) {
    if (regional) expectWind(wind, 2, -1);
    else expect(wind).toBeNull();
  }
  const counts = () => request.get('/__test/awc-counts').then(response => response.json());
  const acquired = (await counts()).gridFiles;
  expect(downloads.some(url => /\.zwb\//.test(url))).toBe(regional);
  expect(downloads.some(url => /\.(zwp|zwt)\.gz$/.test(url))).toBe(!regional);
  expect(acquired).toBeGreaterThan(1); expect(acquired).toBeLessThan(15);
  const second = await route(6600);
  expect(second.samples).toEqual(first.samples);
  expect((await counts()).gridFiles).toBe(acquired);
  // The fixture has no PWA asset cache: keep JS workers available while the
  // forecast service is offline, as in the existing native-cache regressions.
  await context.route(FORECAST_REQUESTS, route => route.abort());
  await page.reload();
  const offline = await route();
  expect(offline.samples).toEqual(first.samples); expect(offline.stale).toBe(true);
  expect((await counts()).gridFiles).toBe(acquired);
});
