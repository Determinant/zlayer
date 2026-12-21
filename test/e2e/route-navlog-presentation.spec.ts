import { test, expect, type Page, type Locator } from './route-test';
import type {} from '../browser/profile-probe';
import type {} from '../browser/wind-probe';

const layouts = [
  { name: 'desktop', width: 1280, height: 900, theme: 'dark', density: 1, spacing: false },
  { name: 'phone', width: 320, height: 568, theme: 'light', density: 1, spacing: false },
  { name: 'enlarged', width: 640, height: 450, theme: 'dark', density: 2, spacing: true },
] as const;

async function open(page: Page, theme: string, spacing: boolean, retrying = false) {
  await page.addInitScript(() => {
    localStorage.setItem('zlayer-plugin:routes:profile-airspace', JSON.stringify({ version: 1, value: false }));
    localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({ version: 2,
      entries: ['370000N1220000W', '370000N1210000W', '370000N1200000W'].map((text, i) => ({ id: `p-${i}`, text })),
      profile: { cruiseAltitudeFt: 6500, crossings: [{ point: 'removed-point', relation: 'at', altitudeFt: 5000 }], legs: [],
        aircraft: { id: 'test', name: 'Long aircraft performance profile for cross-country planning', cruiseTasKt: 120, cruiseFuelGph: 9.5,
          climb: { cruise: { iasKt: 80, rateFpm: 600 } }, descent: { iasKt: 100, rateFpm: 500 } } },
    }));
  });
  await page.goto('/test/browser/routes.html?profile&profile-probe&wind-probe' + (retrying ? '&retrying' : ''));
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
  if (spacing) await page.addStyleTag({ content: `
    .route-navlog :is(p, li, label, button, input, select, span, summary, h2, h3, h4, dt, dd),
    .route-profile-dialog :is(p, label, button, input, select, span, summary, h2, small) {
      line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important;
    }
    .route-navlog p, .route-profile-dialog p { margin-bottom: 2em !important; }
  ` });
  await page.getByRole('button', { name: 'Route actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Show NavLog', exact: true }).click();
  await expect(page.locator('.route-navlog-reveal')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  await expect(page.locator('.route-navlog-heading')).toContainText('Forecast winds');
}

async function fits(element: Locator) {
  expect(await element.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
}

async function profileLegendFits(page: Page) {
  await page.getByRole('slider', { name: 'Profile horizontal zoom' }).fill('20');
  await page.getByRole('slider', { name: 'Terrain corridor nautical miles each side' }).fill('8');
  const legend = page.locator('.profile-terrain-legend');
  await expect(legend.locator('title')).toContainText('within ±8 NM');
  await expect(legend.locator('text')).toHaveText(['Width', '100%', '50%', '25%']);
  await expect(page.locator('.profile-corridor strong')).toHaveText('±8 NM');
  await page.evaluate(() => document.fonts.ready);
  const bounds = await page.locator('.navlog-profile').evaluate(element => {
    const box = (selector: string) => {
      const rect = element.querySelector(selector)!.getBoundingClientRect();
      return { left: rect.left, right: rect.right };
    };
    const items = [...element.querySelector('.profile-terrain-legend-items')!.children].map(item => {
      const rect = item.getBoundingClientRect();
      return { left: rect.left, right: rect.right };
    });
    const axes = element.querySelectorAll('.route-profile-chart > svg > text.profile-axis');
    return { items, width: box('.profile-terrain-legend > text'), zoom: box('.profile-view-controls input'),
      terrain: box('.profile-corridor input'), value: box('.profile-corridor strong'),
      distance: axes[axes.length - 1]!.getBoundingClientRect().left };
  });
  expect(bounds.items).toHaveLength(6);
  expect(Math.abs(bounds.items[0]!.left - bounds.zoom.left)).toBeLessThan(1);
  expect(Math.abs(bounds.items[0]!.left - bounds.terrain.left)).toBeLessThan(1);
  expect(bounds.items[0]!.left - bounds.width.right).toBeGreaterThanOrEqual(6);
  for (let i = 0; i < bounds.items.length; i += 2) {
    expect(bounds.items[i + 1]!.left - bounds.items[i]!.right).toBeGreaterThanOrEqual(3);
    if (i + 2 < bounds.items.length) expect(bounds.items[i + 2]!.left - bounds.items[i + 1]!.right).toBeGreaterThanOrEqual(6);
  }
  expect(bounds.distance - bounds.items.at(-1)!.right).toBeGreaterThanOrEqual(6);
  expect(bounds.value.left - bounds.terrain.right).toBeGreaterThanOrEqual(5);
}

test('NavLog protects unmatched settings throughout a reference retry despite a previous ready result', async ({ page }) => {
  await open(page, 'dark', false, true);
  const issues = page.getByRole('region', { name: 'Altitude planning issues' });
  await expect(issues).toContainText('until the route is fully resolved');
  await expect(issues.getByRole('button', { name: 'Clear unmatched' })).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('route-fixture-refresh')));
  await expect(issues.getByRole('button', { name: 'Clear unmatched' })).toBeEnabled();
});

for (const layout of layouts) {
  test(`NavLog conditional states and source details fit ${layout.name}`, async ({ browser }, info) => {
    const context = await browser.newContext({ baseURL: String(info.project.use.baseURL),
      viewport: layout, deviceScaleFactor: layout.density, hasTouch: layout.name === 'phone', isMobile: layout.name === 'phone' });
    const page = await context.newPage();
    try {
      await open(page, layout.theme, layout.spacing);
      await page.locator('.profile-disclosure[open] > summary').click();
      const issues = page.getByRole('region', { name: 'Altitude planning issues' });
      await expect(issues).toContainText('1 altitude setting no longer matches this route.');
      await fits(issues);
      await issues.getByRole('button', { name: 'Clear unmatched' }).click();
      await expect(issues).toHaveCount(0);
      await expect(page.locator('.route-navlog-heading')).toContainText('Forecast winds');
      const before = await page.evaluate(() => {
        window.windProbe.deferred = true; window.windProbe.update(); return window.windProbe.calls.length;
      });
      await expect.poll(() => page.evaluate(() => window.windProbe.calls.length)).toBeGreaterThan(before);
      const failure = 'Forecast download unavailable: https://weather.example.test/' + 'long-source-identity-'.repeat(12);
      await page.evaluate(failure => window.windProbe.calls.at(-1)!.reject(failure), failure);
      const header = page.locator('.route-navlog-heading');
      await expect(header).toContainText('refresh failed');
      await expect(header).not.toContainText(failure);
      const details = page.locator('.navlog-wind-details');
      await details.locator('summary').focus(); await page.keyboard.press('Enter');
      await expect(details.getByText(failure, { exact: true })).toBeVisible();
      await expect(details).toContainText('HRRR run');
      await fits(header); await fits(details);
      await details.getByText(failure, { exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('wind-failure.png') });
      await page.evaluate(() => { window.windProbe.deferred = false; });
      await page.getByRole('button', { name: 'Retry winds', exact: true }).click();
      await expect(header).not.toContainText('refresh failed');
      await expect(details).not.toContainText(failure);

      await page.locator('.profile-disclosure:not([open]) > summary').click();
      const terrain = page.getByRole('group', { name: 'Terrain status' });
      await expect(terrain).toContainText('Sampled terrain maxima');
      await profileLegendFits(page);
      await page.evaluate(() => { window.profileProbe.mode = 'partial'; window.profileProbe.source('partial'); });
      await expect(terrain).toContainText('Terrain coverage incomplete');
      await page.evaluate(() => { window.profileProbe.mode = 'error'; });
      await terrain.getByRole('button', { name: 'Retry terrain' }).click();
      await expect(terrain).toContainText('Terrain refresh failed');
      await terrain.locator('summary').focus(); await page.keyboard.press('Enter');
      await expect(terrain.getByText('Probe unavailable')).toBeVisible();
      await fits(terrain);
      await page.screenshot({ path: info.outputPath('terrain-failure.png') });
      await page.evaluate(() => window.profileConnections.terrain.deactivate());
      await expect(terrain).toContainText('Enable Terrain');
      await expect(terrain.getByRole('button')).toHaveCount(0);
      await fits(page.getByRole('region', { name: 'NavLog', exact: true }));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await context.close(); }
  });

  test(`NavLog editors keep actions and failures reachable on ${layout.name}`, async ({ browser }, info) => {
    const context = await browser.newContext({ baseURL: String(info.project.use.baseURL),
      viewport: layout, deviceScaleFactor: layout.density, hasTouch: layout.name === 'phone', isMobile: layout.name === 'phone' });
    const page = await context.newPage();
    try {
      await open(page, layout.theme, layout.spacing);
      const phone = layout.name === 'phone';
      const activate = (control: Locator) => phone ? control.tap() : control.click();
      const editAltitude = page.getByRole('button', { name: 'Edit altitude at 370000N1210000W', exact: true });
      if (phone) {
        expect(await page.locator('.route-navlog-row').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height))).toEqual([32, 32, 32]);
        expect(await page.getByLabel('NavLog rows', { exact: true }).evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
      }
      await activate(editAltitude);
      const altitude = page.getByRole('dialog');
      if (phone) {
        const heights = await altitude.locator('input, select, button').evaluateAll(elements => elements.map(el => el.getBoundingClientRect().height));
        expect(heights.length).toBeGreaterThan(0);
        expect(heights.every(height => height === 32)).toBe(true);
        const actions = await altitude.locator('.profile-dialog-actions button').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().top));
        expect(actions).toHaveLength(3);
        expect(new Set(actions).size).toBe(1);
      }
      await altitude.getByLabel('Incoming leg climb performance').selectOption('custom');
      await altitude.getByLabel('Leg climb rate ft/min').fill('6000');
      await fits(altitude);
      await expect(altitude.getByRole('button', { name: 'Apply', exact: true })).toBeInViewport();
      await altitude.getByLabel('Crossing minimum ft MSL').fill('19000');
      await activate(altitude.getByRole('button', { name: 'Apply', exact: true }));
      await expect(altitude.getByLabel('Crossing minimum ft MSL')).toBeFocused();
      expect(await altitude.getByLabel('Crossing minimum ft MSL').evaluate((el: HTMLInputElement) => el.validity.rangeOverflow)).toBe(true);
      await page.screenshot({ path: info.outputPath('altitude-validation.png') });
      if (phone) {
        await altitude.getByLabel('Leg climb speed KIAS', { exact: true }).fill('80');
        await altitude.getByLabel('Leg climb rate ft/min', { exact: true }).fill('600');
        await altitude.getByLabel('Crossing minimum ft MSL').fill('3500');
        await expect(altitude.getByLabel('Crossing maximum ft MSL')).toHaveValue('3500');
        await altitude.getByLabel('Crossing maximum ft MSL').fill('');
        await activate(altitude.getByRole('button', { name: 'Apply', exact: true }));
        await expect(editAltitude).toContainText('6,500·');
        await expect(editAltitude.locator('small')).toHaveText('≥3,500');
      } else await page.keyboard.press('Escape');

      await page.evaluate(() => localStorage.setItem('zlayer-plugin:routes:aircraft', JSON.stringify({ version: 999 })));
      const aircraftButton = page.getByRole('button', { name: 'Aircraft Performance', exact: true });
      await activate(aircraftButton);
      const aircraft = page.getByRole('dialog', { name: 'Aircraft Performance' });
      await expect(aircraft.getByRole('alert')).toContainText('Saved aircraft could not be read');
      await expect(aircraft.getByRole('alert')).toBeInViewport();
      await expect(aircraft.getByRole('button', { name: 'Save & use' })).toBeInViewport();
      await fits(aircraft);
      if (phone) {
        for (const [label, value] of [['Cruise speed KTAS', '120'], ['Cruise fuel flow GPH', '9.5'],
          ['Cruise climb speed KIAS', '80'], ['Cruise climb rate ft/min', '600'], ['Cruise climb fuel flow GPH', '12.2'],
          ['Descent speed KIAS', '100'], ['Descent rate ft/min', '500']]) {
          await aircraft.getByLabel(label!, { exact: true }).fill(value!);
        }
        const fields = await aircraft.locator('.aircraft-performance-row').nth(1).locator('input').evaluateAll(inputs =>
          inputs.map(input => { const box = input.getBoundingClientRect(); return { left: box.left, right: box.right, width: box.width }; }));
        expect(fields).toHaveLength(3);
        expect(fields.every(field => field.width >= 45)).toBe(true);
        expect(fields[1]!.left).toBeGreaterThanOrEqual(fields[0]!.right);
        expect(fields[2]!.left).toBeGreaterThanOrEqual(fields[1]!.right);
        await activate(aircraft.getByRole('button', { name: 'Cancel', exact: true }));
        await expect(aircraft).toBeHidden();
        await activate(aircraftButton);
      }
      await page.screenshot({ path: info.outputPath('aircraft-storage-failure.png') });
      await activate(aircraft.getByRole('button', { name: 'Save & use' }));
      await expect(aircraft).toBeVisible();
      await expect(aircraft.getByRole('alert')).toContainText('left untouched');
      await page.evaluate(() => {
        localStorage.removeItem('zlayer-plugin:routes:aircraft');
        window.dispatchEvent(new Event('zlayer-route-aircraft-changed'));
      });
      await activate(aircraft.getByRole('button', { name: 'Save & use' }));
      await expect(aircraft).toBeHidden();
      await expect(aircraftButton).toBeFocused();
      if (phone) {
        await expect(page.getByText('Sampled terrain maxima', { exact: true })).toBeVisible();
        const graph = page.locator('.route-profile-chart > svg');
        await graph.tap({ position: { x: 100, y: 55 } });
        await expect(graph).toHaveCSS('outline-style', 'none');
        expect(await page.getByLabel('NavLog rows', { exact: true }).evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
        expect(await page.locator('.route-navlog-row').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height))).toEqual([32, 32, 32]);
      }
    } finally { await context.close(); }
  });
}

test('an equivalent reference refresh preserves in-progress crossing edits', async ({ page }) => {
  await open(page, 'dark', false, true);
  await page.getByRole('button', { name: 'Edit altitude at 370000N1210000W', exact: true }).click();
  const limit = page.getByLabel('Crossing maximum ft MSL');
  await limit.fill('10500');
  await page.evaluate(() => window.dispatchEvent(new Event('route-fixture-refresh')));
  await expect(page.getByRole('button', { name: 'Clear unmatched', includeHidden: true })).toBeEnabled();
  await expect(limit).toHaveValue('10500');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await page.getByRole('button', { name: 'Edit altitude at 370000N1210000W', exact: true }).click();
  await expect(limit).toHaveValue('10500');
});

test('a different saved aircraft with the same ID stays distinct from the route snapshot', async ({ page }) => {
  await open(page, 'dark', false);
  const key = 'zlayer-plugin:routes:aircraft';
  await page.evaluate(key => {
    const { profile } = JSON.parse(localStorage.getItem('zlayer-plugin:routes:draft')!);
    localStorage.setItem(key, JSON.stringify({ version: 1, aircraft: [{ ...profile.aircraft, name: 'New', cruiseTasKt: 160 }] }));
  }, key);
  await page.getByRole('button', { name: 'Aircraft Performance', exact: true }).click();
  const choices = page.getByLabel('Saved aircraft', { exact: true }), speed = page.getByLabel('Cruise speed KTAS');
  await expect(choices).toHaveValue('snapshot');
  await expect(speed).toHaveValue('120');
  await choices.selectOption({ label: 'New' });
  await expect(speed).toHaveValue('160');
  await choices.selectOption({ label: 'Route aircraft snapshot' });
  await expect(speed).toHaveValue('120');
  await page.getByRole('button', { name: 'Save copy & use' }).click();
  await expect(choices).toHaveCount(0);
  const library = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).aircraft, key);
  expect(library).toMatchObject([{ id: 'test', cruiseTasKt: 160 }, { cruiseTasKt: 120 }]);
  expect(library[1].id).not.toBe('test');
});
