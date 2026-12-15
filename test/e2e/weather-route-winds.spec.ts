import { test, expect } from '@playwright/test';
import { WEATHER_NOW } from '../fixtures/awc-advisories';
import { FORECAST_REQUESTS, RAW_WEATHER_REQUESTS } from './weather-requests';

for (const first of ['route', 'map', 'concurrent'] as const) test(`${first} wind demand shares catalog and pressure downloads with the other consumer`, async ({ page, context, request }) => {
  test.setTimeout(120_000);
  await request.post('/__test/reset');
  await context.route(RAW_WEATHER_REQUESTS, route => route.abort());
  await page.clock.install({ time: WEATHER_NOW });
  const downloads: string[] = [];
  page.on('request', request => { if (/\/api\/weather\/grids\//.test(request.url())) downloads.push(request.url()); });
  await page.goto('/test/browser/weather-native.html');
  const route = () => page.evaluate(time => window.nativeWeather.routeWinds([5940, 6500, 100], time), WEATHER_NOW);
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
  await request.post('/__test/reset');
  await context.route(RAW_WEATHER_REQUESTS, route => route.abort());
  if (!regional) await context.route('**/api/weather/grids/winds.json', async route => {
    const response = await route.fetch();
    const { windBlocks: _blocks, surfaceFrames: _surface, ...catalog } = await response.json();
    await route.fulfill({ response, json: catalog });
  });
  const downloads: string[] = [];
  page.on('request', request => { if (/\/api\/weather\/grids\//.test(request.url())) downloads.push(request.url()); });
  await page.clock.install({ time: WEATHER_NOW });
  await page.goto('/test/browser/weather-native.html');
  const first = await page.evaluate(time => window.nativeWeather.routeWinds([5940, 6500, 4940, 4930, 100], time), WEATHER_NOW);
  expect(first.samples).toHaveLength(5);
  expect(first.samples[4]).toBeNull();
  // Fixture U/V are 10/5 m/s at every pressure. At 100°W the HRRR
  // Lambert convergence is sin(38.5°) * (-100° + 97.5°). Allow the
  // 0.1 kt source quantization and nearest-native-cell rotation.
  const angle = Math.sin(38.5 * Math.PI / 180) * -2.5 * Math.PI / 180;
  const east = (10 * Math.cos(angle) + 5 * Math.sin(angle)) * 1.94384;
  const north = (-10 * Math.sin(angle) + 5 * Math.cos(angle)) * 1.94384;
  for (const sample of first.samples.slice(0, 2)) {
    expect(sample).not.toBeNull();
    expect(Math.abs(sample!.eastKt - east)).toBeLessThan(.1);
    expect(Math.abs(sample!.northKt - north)).toBeLessThan(.1);
  }
  // Model terrain is 1,500 m; the lowest pressure wind is at 4,950 ft.
  // The two above-ground points below it use the distinct 10 m forecast.
  const surfaceEast = (2 * Math.cos(angle) - Math.sin(angle)) * 1.94384;
  const surfaceNorth = (-2 * Math.sin(angle) - Math.cos(angle)) * 1.94384;
  for (const sample of first.samples.slice(2, 4)) {
    if (!regional) { expect(sample).toBeNull(); continue; }
    expect(sample).not.toBeNull();
    expect(Math.abs(sample!.eastKt - surfaceEast)).toBeLessThan(.1);
    expect(Math.abs(sample!.northKt - surfaceNorth)).toBeLessThan(.1);
  }
  const counts = () => request.get('/__test/awc-counts').then(response => response.json());
  const acquired = (await counts()).gridFiles;
  expect(downloads.some(url => /\.zwb\//.test(url))).toBe(regional);
  expect(downloads.some(url => /\.(zwp|zwt)\.gz$/.test(url))).toBe(!regional);
  expect(acquired).toBeGreaterThan(1); expect(acquired).toBeLessThan(15);
  const second = await page.evaluate(time => window.nativeWeather.routeWinds([5940, 6600, 4940, 4930, 100], time), WEATHER_NOW);
  expect(second.samples).toEqual(first.samples);
  expect((await counts()).gridFiles).toBe(acquired);
  // The fixture has no PWA asset cache: keep JS workers available while the
  // forecast service is offline, as in the existing native-cache regressions.
  await context.route(FORECAST_REQUESTS, route => route.abort());
  await page.reload();
  const offline = await page.evaluate(time => window.nativeWeather.routeWinds([5940, 6500, 4940, 4930, 100], time), WEATHER_NOW);
  expect(offline.samples).toEqual(first.samples); expect(offline.stale).toBe(true);
  expect((await counts()).gridFiles).toBe(acquired);
});
