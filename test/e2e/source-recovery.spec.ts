import { test, expect, type Page, type Route } from '@playwright/test';
import { decode } from 'fast-png';

test.beforeEach(async ({ page }) => {
  // These cases disable service workers to intercept individual source requests.
  // Chart archives require worker control; keep that separate from UI recovery.
  await page.addInitScript(() => localStorage.setItem('zlayers-map-preferences-v1',
    JSON.stringify({ chartBase: '', ownshipEnabled: false })));
});

async function openApproach(page: Page) {
  await page.getByLabel('Search navigation data').fill('KSBA');
  await page.locator('.search-results button').filter({ hasText: 'KSBA' }).click();
  await page.getByRole('tab', { name: 'Plates', exact: true }).click();
  await page.getByRole('button', { name: /TEST APPROACH/ }).click();
}

test('airport search stays usable while another navigation feed is pending', async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => { Reflect.deleteProperty(Navigator.prototype, 'serviceWorker'); });
  let hold!: (route: Route) => void;
  const pending = new Promise<Route>(resolve => { hold = resolve; });
  await page.route('**/nav/fixes.geojson*', hold);
  await page.goto('/');
  await expect(page.getByLabel('Search navigation data')).toBeAttached();
  // The startup escape appears after fifteen seconds of unfinished map data.
  await page.clock.fastForward(15_001);
  await page.getByRole('button', { name: 'Open workspace', exact: true }).click();
  await page.getByLabel('Search navigation data').fill('KSBA');
  const held = await pending;
  try {
    const airport = page.locator('.search-results button').filter({ hasText: 'KSBA' });
    await expect(airport).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Loading more results…' })).toBeVisible();
    await airport.click();
    await expect(page.getByRole('tab', { name: 'Plates', exact: true })).toBeVisible();
    await expect(page.locator('.search-results')).toHaveCount(0);
  } finally { await held.continue(); }
  await expect(page.locator('.search-results')).toHaveCount(0);
});

for (const delayed of ['fixes.geojson', 'preferred-routes.json']) {
  test(`the first two route waypoints render while ${delayed} is pending`, async ({ page }, testInfo) => {
    await page.clock.install();
    await page.addInitScript(() => {
      Reflect.deleteProperty(Navigator.prototype, 'serviceWorker');
      localStorage.setItem('zlayers-map-view-v1', JSON.stringify({ version: 1,
        center: [-119.145, 34.227], zoom: 8, bearing: 0, pitch: 0 }));
    });
    let hold!: (route: Route) => void;
    const pending = new Promise<Route>(resolve => { hold = resolve; });
    await page.route(`**/nav/${delayed}*`, hold);
    await page.goto('/');
    if (delayed === 'fixes.geojson') {
      await expect(page.getByLabel('Search navigation data')).toBeAttached();
      await page.clock.fastForward(15_001);
      await page.getByRole('button', { name: 'Open workspace', exact: true }).click();
    }
    const input = page.getByRole('textbox', { name: 'Add route waypoint', exact: true });
    await expect(input).toBeVisible();
    await expect(page.locator('.route-token')).toHaveCount(0);
    const blueRoutePixels = async () => {
      const png = decode(await page.locator('.maplibregl-canvas').screenshot({ path: testInfo.outputPath('pending-route-map.png') }));
      let blue = 0;
      for (let y = Math.floor(png.height / 2) - 40; y < png.height / 2 + 40; y++) {
        for (let x = Math.floor(png.width / 2) - 40; x < png.width / 2 + 40; x++) {
          const offset = (y * png.width + x) * png.channels;
          // The translucent route blends with its halo and underlying terrain.
          if (png.data[offset + 2]! - png.data[offset]! > 50 && png.data[offset + 1]! - png.data[offset]! > 30) blue++;
        }
      }
      return blue;
    };
    await expect.poll(blueRoutePixels).toBe(0);
    await input.fill('KSBA KSMO');
    await input.press('Enter');
    const held = await pending;
    try {
      const assertRoute = async () => {
        await expect(page.locator('.route-token.is-airports')).toHaveCount(2);
        await expect(page.locator('#route-summary')).toHaveText('Loading FAA index…');
        // The route crosses the map center, away from its airport symbols.
        // Check actual blue line pixels while the unrelated request is held.
        await expect.poll(blueRoutePixels).toBeGreaterThan(100);
      };
      await assertRoute();
      await page.getByRole('button', { name: 'Route actions', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Clear Route', exact: true }).click();
      await expect(page.locator('.route-token')).toHaveCount(0);
      await expect.poll(blueRoutePixels).toBe(0);
      await input.fill('KSMO KSBA');
      await input.press('Enter');
      await assertRoute();
      await page.screenshot({ path: testInfo.outputPath('route-with-pending-reference.png') });
    } finally { await held.continue(); }
    await expect(page.locator('#route-summary')).toHaveCount(0);
    await expect(page.getByRole('status', { name: 'Route totals' })).toContainText('73.3 NM');
    await expect(page.locator('.route-token.is-airports')).toHaveCount(2);
  });
}

for (const renderer of ['canvas', 'viewer'] as const) {
  test(`${renderer} offers working recovery after a failed module download`, async ({ page }) => {
    await page.addInitScript(() => { Reflect.deleteProperty(Navigator.prototype, 'serviceWorker'); });
    let blocked = true;
    const intercept = () => page.route(`**/assets/${renderer}-*.js`, route => blocked ? route.abort('failed') : route.continue());
    if (renderer === 'canvas') await intercept();
    await page.goto('/');
    if (renderer === 'viewer') {
      // The shared viewer-dialog chunk belongs to startup; fail only the lazy renderer.
      await expect(page.getByLabel('Settings and offline downloads')).toBeVisible();
      await intercept();
      await openApproach(page);
    }
    const failure = page.getByRole('alert').filter({ hasText: 'Failed to fetch dynamically imported module' });
    await expect(failure).toBeVisible();
    blocked = false;
    if (renderer === 'viewer') {
      // A fresh React.lazy instance still sees the browser's failed module entry.
      await failure.getByRole('button', { name: 'Retry', exact: true }).click();
      await expect(failure).toBeVisible();
    }
    await failure.getByRole('button', { name: 'Reload app', exact: true }).click();
    if (renderer === 'viewer') {
      // Reload restores the selected plate and its modal automatically.
      await expect(page.getByText('Available offline', { exact: true })).toBeVisible();
      await expect(page.locator('.procedure-page-loading')).toHaveCount(0);
    } else await expect(page.getByRole('region', { name: 'Map', exact: true })).toBeVisible();
    await expect(failure).toHaveCount(0);
  });
}

test('settings opens without further code downloads and keeps state on reopening', async ({ page }) => {
  // Exercise online fallback when the browser cannot precache a complete shell.
  await page.addInitScript(() => { Reflect.deleteProperty(Navigator.prototype, 'serviceWorker'); });
  await page.goto('/');
  const launcher = page.getByLabel('Settings and offline downloads');
  await expect(launcher).toBeEnabled();
  await page.route('**/assets/*.js', route => route.abort('failed'));
  await launcher.click();
  await page.getByRole('tab', { name: 'Offline', exact: true }).click();
  const search = page.getByLabel('Find a state or territory');
  await expect(search).toBeVisible();
  await search.fill('California');
  await page.getByLabel('Close settings').click();
  await launcher.click();
  await expect(search).toHaveValue('California');
});

for (const delayed of ['procedures', 'supplements'] as const) {
  test(`available airport plates remain usable while ${delayed} metadata is pending`, async ({ page }) => {
    await page.addInitScript(() => { Reflect.deleteProperty(Navigator.prototype, 'serviceWorker'); });
    let hold!: (route: Route) => void;
    const pending = new Promise<Route>(resolve => { hold = resolve; });
    const path = delayed === 'procedures' ? '**/tpp/catalog.json*' : '**/cs/catalog.json*';
    await page.route(path, hold);
    await page.goto('/');
    await page.getByLabel('Search navigation data').fill('KSBA');
    await page.locator('.search-results button').filter({ hasText: 'KSBA' }).click();
    await page.getByRole('tab', { name: 'Plates', exact: true }).click();
    const held = await pending;
    try {
      const available = page.getByRole('button', { name: delayed === 'procedures' ? /Chart Supplement/ : /TEST APPROACH/ });
      await expect(available).toBeVisible();
      await expect(page.getByText(delayed === 'procedures' ? 'Loading procedures…' : 'Loading Chart Supplement…', { exact: true })).toBeVisible();
      await available.click();
      await expect(page.getByText('Available offline', { exact: true })).toBeVisible();
      await expect(page.locator('.procedure-page-loading')).toHaveCount(0);
      await page.getByLabel('Close plate').click();
    } finally { await held.continue(); }
    await page.getByRole('button', { name: 'Show KSBA details', exact: true }).click();
    await expect(page.getByRole('button', { name: /TEST APPROACH/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Chart Supplement/ })).toBeVisible();
  });
}
