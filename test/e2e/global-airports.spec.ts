import { expect, type Page, type APIRequestContext } from '@playwright/test';
import { test } from './persistent-webkit';
import { AIRPORT_STATIONS_SOURCE, AIRPORT_STATIONS_REFRESH_MS, isAirportStations, type AirportStations } from '@zlayer/contracts';
import { selectNavigationResult } from './navigation-search';

// Keep a live clock for WebKit compositor screenshots; only recovery tests advance time.
const now = Date.now();
const catalog = (): AirportStations => ({ schemaVersion: 1, source: AIRPORT_STATIONS_SOURCE, sourceHash: 'a'.repeat(64),
  publishedAt: now - 3600_000, checkedAt: now, unlocated: [], stations: [
    { id: 'ZUUU', name: 'Chengdu/Shuangliu Intl', country: 'CN', coordinates: [103.95, 30.576], elevationM: 494, metar: true, taf: true },
    { id: 'ZSPD', name: 'Shanghai/Pudong Intl', country: 'CN', coordinates: [121.8, 31.146], elevationM: 4, metar: true, taf: true },
  ] });

// Mutate origin fixtures so WebKit service-worker requests exercise the same data.
test.beforeEach(async ({ request }) => { await request.post('/__test/reset'); });
test.afterEach(async ({ request }) => { await request.post('/__test/reset'); });
const counts = async (request: APIRequestContext): Promise<{ catalogs: number; metars: string[] }> =>
  (await request.get('/__test/airport-station-counts')).json();
const control = async (request: APIRequestContext, data: Record<string, unknown>) => {
  expect((await request.post('/__test/airport-stations', { data })).ok()).toBe(true);
};
const reports = () => ({ catalog: catalog(),
  metars: catalog().stations.map(s => ({ type: 'Feature', geometry: { type: 'Point', coordinates: s.coordinates },
    properties: { id: s.id, obsTime: now / 1000, fltcat: s.id === 'ZUUU' ? 'IFR' : 'VFR',
      rawOb: `METAR ${s.id} 250100Z 23003MPS ${s.id === 'ZUUU' ? '5000 BR BKN008 08/08' : 'CAVOK 15/08'} Q1027 NOSIG`,
      wdir: 230, wspd: 6, visib: s.id === 'ZUUU' ? 3.11 : '6+', ceil: s.id === 'ZUUU' ? 8 : null, altim: 1027 } })),
  tafs: catalog().stations.map(s => ({ icaoId: s.id, lat: s.coordinates[1], lon: s.coordinates[0],
    issueTime: new Date(now).toISOString(), validTimeFrom: now / 1000, validTimeTo: now / 1000 + 86400,
    rawTAF: `TAF ${s.id} 250100Z 2501/2601 22003MPS 5000 BR FEW050`, fcsts: [] })),
});

async function centerPixel(page: Page) {
  const png = await page.locator('.maplibregl-canvas').screenshot();
  return page.evaluate(async encoded => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${encoded}`)).blob());
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); image.close();
    return [...context.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data].slice(0, 3);
  }, png.toString('base64'));
}

async function centerColorError(page: Page, expected: readonly number[]) {
  const actual = await centerPixel(page);
  return Math.max(...actual.map((channel, index) => Math.abs(channel - expected[index]!)));
}

for (const phone of [false, true]) test.describe(`global airport weather (${phone ? 'phone' : 'desktop'})`, () => {
  test.use(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 2 } : {});
  test('global pins load independently, acquire only visible reports, open METAR/TAF and survive offline restart', async ({ page, request }, testInfo) => {
    await control(request, { ...reports(), holdCatalog: true, holdMetars: true });
    await page.addInitScript(() => {
      localStorage.setItem('zlayers-map-view-v1', JSON.stringify({ version: 1, center: [103.95, 30.576], zoom: 5 }));
      localStorage.setItem('zlayer-ui:edge-tool', JSON.stringify({ version: 1, value: null }));
    });
    await page.goto('/');
    await expect(page.locator('.app-shell')).toHaveAttribute('aria-busy', 'false');
    await control(request, { holdCatalog: false });
    await expect.poll(async () => (await counts(request)).metars).toContain('ZUUU');
    expect((await counts(request)).metars).not.toContain('ZSPD');
    // Allow one 8-bit level of compositor rounding across pixel densities.
    await expect.poll(() => centerColorError(page, [135, 149, 161])).toBeLessThanOrEqual(1);
    await control(request, { holdMetars: false });
    await expect.poll(() => centerColorError(page, [240, 68, 68])).toBeLessThanOrEqual(1);
    const map = page.locator('.maplibregl-canvas'), box = (await map.boundingBox())!;
    if (phone) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    else await map.click({ position: { x: box.width / 2, y: box.height / 2 } });
    const card = page.locator('.feature-details-panel');
    await expect(card).toContainText('Chengdu/Shuangliu Intl');
    await expect(card).toContainText('AWC station');
    await expect(card.locator('.feature-edition').first()).not.toContainText('FAA');
    await expect(card.getByRole('region', { name: 'METAR', exact: true })).toContainText('METAR ZUUU');
    await expect(card.getByRole('region', { name: 'TAF', exact: true })).toContainText('TAF ZUUU');
    await expect(card.getByRole('tab', { name: 'Plates', exact: true })).toHaveCount(0);
    await expect(card.getByRole('tab', { name: 'NOTAM', exact: true })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('zuuu-weather.png') });
    await selectNavigationResult(page, 'ZSPD');
    await expect(card).toContainText('Shanghai/Pudong Intl');
    await expect(card.getByRole('region', { name: 'METAR', exact: true })).toContainText('METAR ZSPD');
    await expect(card.getByRole('region', { name: 'TAF', exact: true })).toContainText('TAF ZSPD');
    expect((await counts(request)).catalogs).toBe(1);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    // Disconnect the origin: WebKit offline emulation can block worker responses.
    await request.post('/__test/disconnect');
    await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }));
    await page.reload();
    await expect(page.locator('.app-shell')).toHaveAttribute('aria-busy', 'false');
    await selectNavigationResult(page, 'ZUUU');
    await expect(card).toContainText('Chengdu/Shuangliu Intl');
    await expect(card.getByRole('region', { name: 'METAR', exact: true })).toContainText('METAR ZUUU');
    await expect(card.getByRole('region', { name: 'TAF', exact: true })).toContainText('TAF ZUUU');
    await expect(card.getByRole('region', { name: 'METAR', exact: true })).toContainText('Offline');
    expect((await counts(request)).catalogs).toBe(1);
  });
});

test('global reference failure leaves FAA search usable; reconnect repairs discovery and failed refresh retains saved stations', async ({ page, context, request }) => {
  await control(request, { ...reports(), failure: true });
  await page.clock.install({ time: now });
  await page.goto('/');
  await selectNavigationResult(page, 'KSMO');
  await expect(page.locator('.feature-details-panel')).toContainText('FAA');
  await page.getByLabel('Search navigation data').fill('ZUUU');
  await expect(page.locator('.search-warning')).toContainText('Global airport stations');
  await control(request, { failure: false });
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  await context.setOffline(false);
  await page.locator('.search-results button').filter({ hasText: 'ZUUU' }).click();
  await expect(page.locator('.feature-details-panel')).toContainText('AWC station');
  await control(request, { failure: true });
  const before = (await counts(request)).catalogs; await page.clock.fastForward(AIRPORT_STATIONS_REFRESH_MS + 1);
  await expect.poll(async () => (await counts(request)).catalogs).toBeGreaterThan(before);
  await page.getByLabel('Search navigation data').fill('ZSPD');
  await expect(page.locator('.search-warning')).toContainText('Global airport stations');
  await page.locator('.search-results button').filter({ hasText: 'ZSPD' }).click();
  await expect(page.locator('.feature-details-panel')).toContainText('Shanghai/Pudong Intl');
});

test('typed global routes, stash and recommendation previews share late references with NavData disabled and survive offline restart', async ({ page, request }, testInfo) => {
  await control(request, { ...reports(), holdCatalog: true });
  // Restore a workspace saved before the plugin was renamed.
  await page.addInitScript(() => localStorage.setItem('zlayer-ui:plugins-unloaded', JSON.stringify({ version: 1, value: ['navigation'] })));
  await page.goto('/');
  await expect(page.locator('.app-shell')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByLabel('Search navigation data')).toHaveCount(0);
  const input = page.getByRole('textbox', { name: 'Add route waypoint', exact: true });
  await input.fill('ZUUU ZSPD'); await input.press('Enter');
  await expect(page.locator('.route-editor .route-token.is-pending')).toHaveCount(2);
  await page.getByRole('button', { name: 'Advise', exact: true }).click();
  const recommendations = page.locator('#route-recommendations');
  await expect(recommendations).toContainText('Loading airport references');
  await expect(recommendations).not.toContainText('The first and last entries must be airport identifiers');
  await control(request, { holdCatalog: false, failure: true });
  await expect(recommendations.getByRole('alert')).toContainText('Global airport stations');
  await expect(recommendations).toContainText('Airport references are incomplete');
  await expect(recommendations).not.toContainText('The first and last entries must be airport identifiers');
  await control(request, { failure: false });
  await recommendations.getByRole('button', { name: 'Retry references', exact: true }).click();
  await expect(recommendations).toContainText('ZUUU → ZSPD');
  await expect(recommendations.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close recommendations', exact: true }).click();
  const resolved = page.locator('.route-editor .route-token.is-airports');
  await expect(resolved).toHaveText(['ZUUU', 'ZSPD']);
  await expect(page.locator('.route-editor .is-unresolved')).toHaveCount(0);
  await page.getByRole('button', { name: 'Fit route on map', exact: true }).click();
  const action = async (name: string) => {
    await page.getByRole('button', { name: 'Route actions', exact: true }).click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  await action('Save Route');
  const dialog = page.getByRole('dialog', { name: 'Save route', exact: true });
  await expect(dialog.locator('.route-stash-chip.is-airports')).toHaveText(['ZUUU', 'ZSPD']);
  await dialog.getByRole('textbox', { name: 'Name (optional)', exact: true }).fill('China direct');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Close route stash', exact: true }).click();
  await page.getByRole('button', { name: 'Advise', exact: true }).click();
  const preview = page.getByRole('button', { name: 'Preview route China direct: ZUUU ZSPD', exact: true });
  await expect(preview).toBeEnabled();
  await expect(preview).toContainText('NM');
  await page.screenshot({ path: testInfo.outputPath('global-route.png') });
  await page.getByRole('button', { name: 'Use route China direct: ZUUU ZSPD', exact: true }).click();
  await expect(resolved).toHaveText(['ZUUU', 'ZSPD']);
  expect((await counts(request)).catalogs).toBe(2);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await request.post('/__test/disconnect');
  await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }));
  await page.reload();
  await expect(page.locator('.app-shell')).toHaveAttribute('aria-busy', 'false');
  await expect(resolved).toHaveText(['ZUUU', 'ZSPD']);
  await action('Manage Routes');
  await expect(page.getByRole('dialog', { name: 'Route Stash', exact: true }).locator('.route-stash-chip.is-airports')).toHaveText(['ZUUU', 'ZSPD']);
  expect((await counts(request)).catalogs).toBe(2);
});

test('route airports arrive through the info server and recommendations retain healthy navaids when FAA airports fail', async ({ page, request }) => {
  await control(request, { ...reports(), throughInfoServer: true });
  await request.post('/__test/fail-browsing-airports');
  await page.addInitScript(() => localStorage.setItem('zlayer-ui:plugins-unloaded', JSON.stringify({ version: 1, value: ['navdata'] })));
  const response = page.waitForResponse(response => new URL(response.url()).pathname === '/info-server/api/weather/airport-stations.json');
  await page.goto('/');
  const served = await response;
  expect(served.status()).toBe(200);
  expect(served.headers()['x-weather-sha256']).toMatch(/^[a-f0-9]{64}$/);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('zlayer-plugin:navdata:airport-stations'))).not.toBeNull();
  const stations: unknown = await page.evaluate(() => JSON.parse(localStorage.getItem('zlayer-plugin:navdata:airport-stations')!));
  expect(isAirportStations(stations)).toBe(true);
  if (!isAirportStations(stations)) throw new Error('Invalid airport-station response');
  expect(stations.stations.map(s => s.id)).toEqual(['CYVR', 'EGLL', 'EHAM', 'ZSPD', 'ZUUU']);
  await expect(page.locator('.app-shell')).toHaveAttribute('aria-busy', 'false');
  const input = page.getByRole('textbox', { name: 'Add route waypoint', exact: true });
  await input.fill('ZUUU CMA ZSPD'); await input.press('Enter');
  await expect(page.locator('.route-editor .route-token.is-airports')).toHaveText(['ZUUU', 'ZSPD']);
  await expect(page.locator('.route-editor .route-token.is-navaids')).toHaveText(['CMA']);
  await page.getByRole('button', { name: 'Route actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Save Route', exact: true }).click();
  const save = page.getByRole('dialog', { name: 'Save route', exact: true });
  await save.getByRole('textbox', { name: 'Name (optional)', exact: true }).fill('Via CMA');
  await save.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Close route stash', exact: true }).click();
  await page.getByRole('button', { name: 'Advise', exact: true }).click();
  const preview = page.getByRole('button', { name: 'Preview route Via CMA: ZUUU CMA ZSPD', exact: true });
  await expect(preview).toBeEnabled();
  await expect(preview).toContainText('NM');
  await expect(preview).not.toContainText('Partial map');
  expect((await counts(request)).catalogs).toBe(1);
});
