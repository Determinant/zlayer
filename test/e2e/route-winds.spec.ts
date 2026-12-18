import { test, expect, type Page } from './route-test';
import type {} from '../browser/wind-probe';
import { gridFixture } from '../fixtures/awc-grids';
import { WEATHER_NOW } from '../fixtures/awc-advisories';

async function seed(page: Page, cruiseAltitudeFt = 11500, middle = '370000N1210000W') {
  await page.addInitScript(({ cruiseAltitudeFt, middle }) => localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({ version: 2,
    entries: [{ id: 'a', text: '370000N1220000W' }, { id: 'b', text: middle }, { id: 'c', text: '370000N1200000W' }],
    profile: { cruiseAltitudeFt, crossings: [], legs: [], aircraft: { id: 'test', name: 'Wind test', cruiseTasKt: 120, cruiseFuelGph: 8,
      climb: { cruise: { iasKt: 80, rateFpm: 500 } }, descent: { iasKt: 100, rateFpm: 500 } } },
  })), { cruiseAltitudeFt, middle });
}

async function open(page: Page, { unloaded = false, panel = false } = {}) {
  await seed(page);
  await page.goto(`/test/browser/routes.html?profile&profile-probe&wind-probe${unloaded ? '&wind-unloaded' : ''}${panel ? '&profile-panel' : ''}`);
  await expect(page.getByLabel('Route totals')).toHaveAttribute('title', unloaded ? 'No wind data · still-air estimate' : 'Forecast winds');
  await page.getByRole('button', { name: 'Route actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Show NavLog', exact: true }).click();
  await expect(page.locator('.route-navlog-reveal')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
}

test('cruise comparisons request wind only on demand and preserve manual crossing limits', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Edit altitude at 370000N1210000W', exact: true }).click();
  await page.getByLabel('Crossing maximum ft MSL').fill('10500');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByLabel('Route totals')).toHaveAttribute('title', 'Forecast winds');
  const before = await page.evaluate(() => window.windProbe.calls.length);
  await page.getByRole('button', { name: 'Expand altitude profile' }).click();
  const compare = page.locator('.profile-compare');
  await expect(compare).toBeVisible();
  expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(before);
  await compare.locator('summary').click();
  await expect(compare.locator('.profile-estimate').filter({ hasText: 'Forecast winds' })).toHaveCount(3);
  expect(await page.evaluate(() => window.windProbe.calls.length)).toBeGreaterThan(before);
  const field = page.getByLabel('Default cruise altitude ft MSL');
  await expect(field).toHaveValue('11500');
  await compare.getByRole('button', { name: 'Use 9,500 ft cruise target' }).click();
  await expect(field).toHaveValue('9500');
  await page.getByRole('button', { name: 'Edit altitude at 370000N1210000W', exact: true }).click();
  await expect(page.getByLabel('Crossing maximum ft MSL')).toHaveValue('10500');
});

test.describe('ETD editing', () => {
  test.use({ timezoneId: 'America/Los_Angeles', hasTouch: true });

  test('NavLog ETD keeps arbitrary UTC minutes, interpolates winds and shares the Weather timeline', async ({ page, request }) => {
    await request.post('/__test/reset');
    await request.post('/__test/awc-grids', { data: { products: [gridFixture('clouds'), gridFixture('winds')] } });
    await seed(page, 6500); await page.clock.install({ time: WEATHER_NOW });
    await page.goto('/');
    await expect(page.locator('.app-shell')).toHaveAttribute('aria-busy', 'false');
    await page.getByRole('button', { name: 'Show AWC Weather toolbox', exact: true }).click();
    await page.getByRole('switch', { name: 'Show AWC weather', exact: true }).click();
    await page.getByRole('tab', { name: 'Cloud', exact: true }).click();
    await page.getByRole('combobox', { name: 'Forecast overlay', exact: true }).selectOption('cloudCover');
    await expect(page.locator('.awc-grid-status')).toContainText('Valid ');
    await page.getByRole('button', { name: 'Route actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Show NavLog', exact: true }).click();
    const etd = page.getByLabel('Estimated departure time UTC');
    const timeline = page.getByRole('slider', { name: 'Weather forecast time' });
    const now = page.getByRole('button', { name: 'Set departure to Now' });
    await expect(etd).toHaveValue('2026-09-22 21:00');
    await expect(now).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('UTC · Synced with Weather', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Route totals')).toHaveAttribute('title', 'Forecast winds');
    const speeds = await page.locator('.navlog-speed-cell').allTextContents();
    await etd.fill('2026-09-22T21:37'); await etd.press('Enter');
    await expect(timeline).toHaveAttribute('aria-valuetext', 'Sep 22 · 21:37Z');
    await expect(page.getByLabel('Route totals')).toHaveAttribute('title', 'Forecast winds');
    await expect(page.locator('.route-navlog-heading [role="status"]')).toHaveAttribute('title', /Departure 2026-09-22 21:37Z/);
    expect(await page.locator('.navlog-speed-cell').allTextContents()).not.toEqual(speeds);
    await page.locator('.awc-time-controls').getByRole('button', { name: 'Now', exact: true }).click();
    await expect(etd).toHaveValue('2026-09-22 21:00');
    await page.getByRole('button', { name: 'Next weather time', exact: true }).click();
    await expect(etd).toHaveValue('2026-09-22 22:00');
    await now.click();
    await expect(timeline).toHaveAttribute('aria-valuetext', /Now · Sep 22 · 21:00Z/);
    await expect(now).toHaveAttribute('aria-pressed', 'true');
  });

  test('ETD controls align with Cruise and stay usable on compact screens', async ({ page }, testInfo) => {
    const time = Date.UTC(2026, 8, 21, 12);
    await page.clock.install({ time }); await open(page);
    const etd = page.getByLabel('Estimated departure time UTC'), now = page.getByRole('button', { name: 'Set departure to Now' });
    for (const size of [{ width: 320, height: 568 }, { width: 375, height: 667 }, { width: 393, height: 852 }, { width: 430, height: 932 }, { width: 568, height: 320 },
      { width: 599, height: 700 }, { width: 600, height: 700 }, { width: 601, height: 700 }, { width: 640, height: 700 },
      { width: 744, height: 1133 }, { width: 832, height: 906 }, { width: 852, height: 393 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(size);
      await expect(etd).toBeVisible(); await expect(etd).toBeEnabled();
      await etd.fill('2026-09-21T13:17'); await etd.press('Enter');
      await expect(etd).toHaveValue('2026-09-21 13:17');
      await expect(etd).toBeInViewport(); await expect(now).toBeInViewport();
      expect(await page.locator('.profile-toolbar').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await etd.evaluate(element => getComputedStyle(element).fontSize)).toBe('16px');
      const bounds = (await etd.boundingBox())!, button = (await now.boundingBox())!;
      const cruise = (await page.getByLabel('Default cruise altitude ft MSL').boundingBox())!;
      const aircraft = (await page.getByRole('button', { name: 'Aircraft Performance', exact: true }).boundingBox())!;
      const disclosure = (await page.getByRole('button', { name: 'Expand altitude profile', exact: true }).boundingBox())!;
      const profile = (await page.locator('.navlog-profile').boundingBox())!;
      expect(aircraft.y).toBeCloseTo(disclosure.y, 0);
      expect(bounds.x).toBeGreaterThanOrEqual(0); expect(button.x + button.width).toBeLessThanOrEqual(size.width);
      expect(bounds.y).toBeCloseTo(cruise.y, 0); expect(bounds.height).toBeCloseTo(cruise.height, 0);
      expect(bounds.height).toBeCloseTo(button.height, 0);
      if (profile.width <= 640) {
        expect(disclosure.y + disclosure.height).toBeLessThanOrEqual(cruise.y);
        expect(button.y + button.height).toBeLessThanOrEqual(bounds.y);
      } else {
        expect(bounds.y).toBeCloseTo(button.y, 0); expect(aircraft.y).toBeCloseTo(cruise.y, 0);
      }
      expect(await etd.evaluate((element: HTMLInputElement) => {
        const style = getComputedStyle(element), context = document.createElement('canvas').getContext('2d')!;
        context.font = style.font;
        return context.measureText(element.value).width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) <= element.clientWidth;
      })).toBe(true);
      if ([320, 393, 568, 601, 744, 1440].includes(size.width)) await page.screenshot({ path: testInfo.outputPath(`navlog-etd-${size.width}.png`) });
      if (size.height === 320) {
        await page.locator('.route-navlog-row').first().scrollIntoViewIfNeeded();
        await expect(page.locator('.route-navlog-row').first()).toBeInViewport();
      }
      await now.click(); await expect(etd).toHaveValue('2026-09-21 12:00');
    }
    // The live visual viewport can shrink without changing layout media queries.
    await page.setViewportSize({ width: 393, height: 852 });
    await page.evaluate(() => document.documentElement.style.setProperty('--viewport-height', '450px'));
    const panel = (await page.locator('.route-navlog-panel').boundingBox())!;
    expect(panel.height).toBeGreaterThanOrEqual(220); expect(panel.y + panel.height).toBeLessThanOrEqual(450);
    await expect(etd).toBeInViewport();
    await page.locator('.route-navlog-row').first().scrollIntoViewIfNeeded();
    await expect(page.locator('.route-navlog-row').first()).toBeInViewport();
    await page.evaluate(() => document.documentElement.style.removeProperty('--viewport-height'));
    await page.evaluate(time => window.windProbe.time(time + 3600000), time);
    await expect(etd).toHaveValue('2026-09-21 13:00');
    await page.evaluate(() => window.windProbe.connection.deactivate());
    await expect(etd).toBeDisabled(); await expect(now).toBeDisabled();
    await expect(page.getByText('Enable AWC Weather', { exact: true })).toBeVisible();
    await page.evaluate(() => window.windProbe.connection.activate());
    await expect(etd).toBeEnabled(); await expect(etd).toHaveValue('2026-09-21 13:00');
    await page.setViewportSize({ width: 320, height: 568 });
    await etd.fill('invalid'); await etd.press('Enter');
    await expect(page.getByRole('alert')).toBeInViewport();
    expect(await page.locator('.profile-toolbar').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('navlog-etd-error-320.png') });
  });

  test('ETD rejects past or incomplete input, preserves drafts, and Now uses the current instant', async ({ page }) => {
    await page.clock.install({ time: Date.UTC(2026, 8, 21, 12, 2, 13) }); await open(page);
    const etd = page.getByLabel('Estimated departure time UTC'), now = page.getByRole('button', { name: 'Set departure to Now' });
    const calls = await page.evaluate(() => window.windProbe.calls.length);
    await etd.fill('2026-09-21T12:01'); await etd.press('Enter');
    await expect(page.getByRole('alert')).toHaveText('ETD cannot be in the past. Use Now or a future time.');
    await expect(etd).toHaveAttribute('aria-invalid', 'true');
    expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(calls);
    await etd.fill(''); await etd.press('Enter');
    await expect(page.getByRole('alert')).toHaveText('Enter a valid UTC time as YYYY-MM-DD HH:mm.');
    await etd.fill('2027-02-30 13:17'); await etd.press('Enter');
    await expect(page.getByRole('alert')).toHaveText('Enter a valid UTC time as YYYY-MM-DD HH:mm.');
    expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(calls);
    await etd.focus(); await etd.press('Escape');
    await expect(page.getByRole('region', { name: 'NavLog', exact: true })).toBeVisible();
    await expect(etd).toHaveValue('2026-09-21 12:00');
    await etd.fill('2026-09-22T03:19');
    await page.evaluate(() => window.windProbe.republish());
    await expect(etd).toHaveValue('2026-09-22T03:19');
    expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(calls);
    await etd.press('Enter');
    await expect.poll(() => page.evaluate(() => window.windProbe.calls.length)).toBeGreaterThan(calls);
    expect(await page.evaluate(() => window.windProbe.calls.at(-1)!.points[0]!.time)).toBeGreaterThanOrEqual(Date.UTC(2026, 8, 22, 3, 19));
    await now.click();
    await expect(etd).toHaveValue('2026-09-21 12:02'); await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(now).toHaveAttribute('aria-pressed', 'true');
    await page.clock.fastForward(73_000);
    await expect(etd).toHaveValue('2026-09-21 12:03');
    const editedAt = await page.evaluate(() => Date.now());
    const cruise = page.getByLabel('Default cruise altitude ft MSL');
    await cruise.fill('12000'); await cruise.press('Enter');
    await expect.poll(() => page.evaluate(() => window.windProbe.calls.at(-1)!.points[0]!.time)).toBeGreaterThanOrEqual(editedAt);
    await page.clock.fastForward(5000);
    const clickedAt = await page.evaluate(() => Date.now());
    await now.click();
    await expect.poll(() => page.evaluate(() => window.windProbe.calls.at(-1)!.points[0]!.time)).toBeGreaterThanOrEqual(clickedAt);
  });
});

test('wind bridge updates headings, GS and shared totals; unload and stale responses are safe', async ({ page }) => {
  await open(page);
  const totals = page.getByLabel('Route totals'), heading = page.getByRole('columnheader', { name: 'MH/TC', exact: true });
  await expect(heading).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'GS/Wind', exact: true })).toBeVisible();
  const navigation = page.locator('.navlog-course-cell').last();
  const initialHeading = await navigation.locator('span').first().innerText();
  const course = await navigation.locator('span').last().innerText();
  await expect(page.locator('.navlog-speed-cell .navlog-wind').first()).toBeVisible();
  await expect(page.locator('.navlog-wind').first()).toHaveAttribute('aria-label', /Tailwind: 20 kt/);
  await expect(page.locator('.navlog-wind').first()).toHaveClass(/is-tailwind/);
  await expect(page.locator('.navlog-wind-arrow').first()).toBeVisible();
  const tailColor = await page.locator('.navlog-wind').first().evaluate(element => getComputedStyle(element).color);
  const initial = await totals.innerText();
  await expect(page.locator('.route-navlog-heading')).not.toContainText('fixes');
  const last = page.locator('.route-navlog-row').last();
  const minutes = await last.locator('.navlog-time').last().innerText();
  const fuel = await last.locator('.navlog-gallons').last().innerText();
  await expect(totals).toContainText(minutes); await expect(totals).toContainText(fuel);
  const requested = await page.evaluate(() => window.windProbe.calls.at(-1)!.points.map(p => p.time));
  expect(requested.at(-1)! - requested[0]!).toBeGreaterThan(35 * 60_000);
  await page.evaluate(() => { window.windProbe.wind = { eastKt: -20, northKt: -10 }; window.windProbe.update(); });
  await expect(page.locator('.navlog-wind').first()).toHaveAttribute('aria-label', /Headwind: 20 kt/);
  await expect(page.locator('.navlog-wind').first()).toHaveClass(/is-headwind/);
  expect(await page.locator('.navlog-wind').first().evaluate(element => getComputedStyle(element).color)).not.toBe(tailColor);
  expect(await totals.innerText()).not.toBe(initial);
  await expect(navigation.locator('span').last()).toHaveText(course);
  await expect(navigation.locator('span').first()).not.toHaveText(initialHeading);
  await page.evaluate(() => window.windProbe.connection.deactivate());
  await expect(totals).toHaveAttribute('title', 'No wind data · still-air estimate');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.connection.activate(); });
  await expect.poll(() => page.evaluate(() => window.windProbe.calls.at(-1)!.signal.aborted)).toBe(false);
  const pending = await page.evaluate(() => window.windProbe.calls.length - 1);
  await page.evaluate(() => { window.windProbe.deferred = false; window.windProbe.wind = null; window.windProbe.time(Date.UTC(2026, 8, 22)); });
  await expect(totals).toHaveAttribute('title', 'Still air · outside wind coverage');
  await page.evaluate(index => window.windProbe.calls[index]!.resolve(), pending);
  expect(await page.evaluate(index => window.windProbe.calls[index]!.signal.aborted, pending)).toBe(true);
  await expect(totals).toHaveAttribute('title', 'Still air · outside wind coverage');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
});

test('returning to a previous departure cannot resurrect a superseded flight', async ({ page }) => {
  await open(page);
  const totals = page.getByLabel('Route totals');
  const before = await totals.innerText();
  const initial = Date.UTC(2026, 8, 21, 12);
  await page.evaluate(t => { window.windProbe.deferred = true; window.windProbe.time(t + 3_600_000); }, initial);
  await expect(totals).toHaveAttribute('title', 'Loading winds · still-air estimate');
  const call = await page.evaluate(() => window.windProbe.calls.length - 1);
  await page.evaluate(t => window.windProbe.time(t), initial);
  await expect.poll(() => page.evaluate(i => window.windProbe.calls[i]!.signal.aborted, call)).toBe(true);
  await expect(totals).toHaveAttribute('title', 'Loading winds · still-air estimate');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
  await expect(totals).not.toHaveText(before, { useInnerText: true });
  await page.evaluate(i => { window.windProbe.calls[i]!.resolve(); window.windProbe.calls.at(-1)!.reject('Offline'); }, call);
  await expect(totals).toHaveAttribute('title', 'Winds unavailable · still-air estimate');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
});

test('zero-distance visits do not turn full forecast coverage into partial coverage', async ({ page }) => {
  await seed(page, 11500, '370000N1220000W');
  await page.goto('/test/browser/routes.html?profile&profile-probe&wind-probe');
  await expect(page.getByLabel('Route totals')).toHaveAttribute('title', 'Forecast winds');
});

test('unchanged wind context publications leave the settled flight and profile stable', async ({ page }) => {
  await page.clock.install();
  await open(page);
  const calls = await page.evaluate(() => window.windProbe.calls.length);
  await page.getByRole('spinbutton', { name: 'Default cruise altitude ft MSL' }).focus();
  await page.getByRole('button', { name: 'Expand altitude profile' }).click();
  const totals = await page.getByLabel('Route totals').innerText();
  for (let second = 0; second < 10; second++) {
    await page.evaluate(() => window.windProbe.republish());
    await page.clock.runFor(1000);
    await expect(page.getByLabel('Route totals')).toHaveAttribute('title', 'Forecast winds');
    await expect(page.getByLabel('Route totals')).toHaveText(totals, { useInnerText: true });
    expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(calls);
  }
  await expect(page.locator('.profile-caption')).toContainText('ISA performance estimate');
});

test('unchanged altitude controls and background wind refresh preserve the first climb', async ({ page }) => {
  await page.clock.install();
  await open(page, { panel: true });
  await page.evaluate(() => window.windProbe.time(null));
  await page.getByRole('button', { name: 'Edit altitude at 370000N1220000W', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '370000N1220000W altitude', exact: true });
  await dialog.getByLabel('Crossing maximum ft MSL').fill('0');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  await page.getByRole('button', { name: 'Expand altitude profile' }).click();
  await expect(page.getByText('Sampled terrain maxima', { exact: true })).toBeVisible();
  const zoom = page.getByRole('slider', { name: 'Profile horizontal zoom' });
  await zoom.fill('20');
  await page.clock.runFor(100);
  const climb = page.locator('.profile-flight').first(), initial = (await climb.getAttribute('d'))!;
  const initialTotals = await totals.innerText();
  const metadata = page.locator('.route-navlog-heading [role="status"]');
  await page.getByRole('tab', { name: 'Clearance', exact: true }).click();
  const calls = await page.evaluate(() => { window.windProbe.deferred = true; return window.windProbe.calls.length; });
  for (const input of [page.getByLabel('Default cruise altitude ft MSL'), page.getByRole('spinbutton', { name: 'Cruise altitude', exact: true })]) {
    await input.focus(); await input.press('Enter');
    await page.clock.runFor(100);
    expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(calls);
    await expect(totals).toHaveAttribute('title', 'Forecast winds');
    await expect(climb).toHaveAttribute('d', initial);
  }
  for (const trigger of ['revision', 'clock']) {
    const calls = await page.evaluate(() => window.windProbe.calls.length), provenance = (await metadata.getAttribute('title'))!;
    await page.evaluate(() => { window.windProbe.deferred = true; });
    if (trigger === 'revision') await page.evaluate(() => window.windProbe.update());
    else await page.clock.fastForward(300_001);
    await expect.poll(() => page.evaluate(() => window.windProbe.calls.length)).toBeGreaterThan(calls);
    await expect(climb).toHaveAttribute('d', initial);
    await expect(totals).toHaveText(initialTotals, { useInnerText: true });
    await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
    expect((await metadata.getAttribute('title'))!.replace(' · refreshing winds', '')).toBe(provenance);
    await page.evaluate(() => { window.windProbe.deferred = false; window.windProbe.calls.at(-1)!.resolve(); });
    await expect(totals).toHaveAttribute('title', 'Forecast winds');
    await expect(climb).toHaveAttribute('d', initial);
    if (trigger === 'clock') await expect(metadata).not.toHaveAttribute('title', provenance);
  }
  // A changed forecast replaces the whole solution once, after all iterations.
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.wind = { eastKt: -20, northKt: 10 }; window.windProbe.update(); });
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
  await expect(climb).toHaveAttribute('d', initial);
  await page.evaluate(() => { window.windProbe.deferred = false; window.windProbe.calls.at(-1)!.resolve(); });
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  await expect(climb).not.toHaveAttribute('d', initial);
  await expect(zoom).toHaveAttribute('aria-valuetext', '2.0 times zoom');
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.time(Date.UTC(2026, 8, 22)); });
  await expect(totals).toHaveAttribute('title', 'Loading winds · still-air estimate');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
  await page.evaluate(() => { window.windProbe.deferred = false; window.windProbe.calls.at(-1)!.resolve(); });
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  // Foreground edits and provider revocation must never keep an obsolete path.
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.update(); });
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
  await page.getByLabel('Default cruise altitude ft MSL').fill('6500');
  await page.getByLabel('Default cruise altitude ft MSL').press('Enter');
  await expect(totals).toHaveAttribute('title', 'Loading winds · still-air estimate');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
  await page.evaluate(() => window.windProbe.connection.deactivate());
  await expect(totals).toHaveAttribute('title', 'No wind data · still-air estimate');
});

test('the full app keeps a settled wind solution stable between five-minute refreshes', async ({ page, request }) => {
  await request.post('/__test/reset');
  await request.post('/__test/awc-grids', { data: { products: [gridFixture('winds')] } });
  await seed(page, 6500);
  await page.clock.install({ time: WEATHER_NOW });
  const downloads: string[] = [];
  page.on('request', request => { if (/\/api\/weather\/grids\//.test(request.url())) downloads.push(request.url()); });
  await page.goto('/');
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Forecast winds', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Route actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Show NavLog', exact: true }).click();
  // Observe even transient Loading-winds publications, not only the final DOM.
  const changes = page.evaluate(() => new Promise<string[]>(resolve => {
    const target = document.querySelector('[aria-label="Route totals"]')!;
    const values: string[] = [];
    const observer = new MutationObserver(records => { for (const record of records) values.push(record.oldValue ?? ''); });
    observer.observe(target, { attributes: true, attributeFilter: ['title'], attributeOldValue: true });
    setTimeout(() => { observer.disconnect(); resolve(values); }, 30_000);
  }));
  const initial = await totals.innerText(), acquired = downloads.length;
  await page.clock.runFor(30_100);
  expect(await changes).toEqual([]);
  await expect(totals).toHaveText(initial, { useInnerText: true });
  expect(downloads.length).toBe(acquired);
  expect(downloads.filter(url => url.endsWith('/winds.json'))).toHaveLength(1);
  await page.clock.fastForward(300_001);
  await expect.poll(() => downloads.filter(url => url.endsWith('/winds.json')).length).toBe(2);
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  await page.clock.runFor(10_000);
  expect(downloads.filter(url => url.endsWith('/winds.json'))).toHaveLength(2);
});

test('unchanged route resolution preserves the completed climb and row performance without another wind calculation', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Edit altitude at 370000N1220000W', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Crossing maximum ft MSL').fill('0');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByLabel('Route totals')).toHaveAttribute('title', 'Forecast winds');
  await page.getByRole('button', { name: 'Expand altitude profile' }).click();
  await expect(page.getByText('Sampled terrain maxima', { exact: true })).toBeVisible();
  const climb = page.locator('.profile-flight').first(), before = (await climb.getAttribute('d'))!;
  const rows = await page.locator('.route-navlog-row').allTextContents();
  const calls = await page.evaluate(() => { window.windProbe.deferred = true; return window.windProbe.calls.length; });
  await page.evaluate(() => window.dispatchEvent(new Event('route-fixture-refresh')));
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByLabel('Route totals')).toHaveAttribute('title', 'Forecast winds');
  await expect(climb).toHaveAttribute('d', before);
  expect(await page.locator('.route-navlog-row').allTextContents()).toEqual(rows);
  expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(calls);
});

test('wind status includes estimated routing while its distance and time remain unmeasured', async ({ page }) => {
  await seed(page, 11500, 'UNKNOWN');
  await page.goto('/test/browser/routes.html?profile&profile-probe&wind-probe');
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Forecast winds · known legs only');
  await expect(totals).toContainText('0.0 NM*');
  await expect(totals).toContainText('— h:mm');
  await page.evaluate(() => { window.windProbe.wind = { eastKt: 0, northKt: 150 }; window.windProbe.update(); });
  await expect(totals).toHaveAttribute('title', 'Wind exceeds aircraft capability · affected times unavailable · known legs only');
  await expect(totals).toContainText('— h:mm');
});

test('a failed background wind refresh retains the climb and provenance until a successful replacement', async ({ page }) => {
  await page.clock.install();
  await open(page);
  await page.evaluate(() => window.windProbe.time(null));
  await page.getByRole('button', { name: 'Edit altitude at 370000N1220000W', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Crossing maximum ft MSL').fill('0');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  await page.getByRole('button', { name: 'Expand altitude profile' }).click();
  await expect(page.getByText('Sampled terrain maxima', { exact: true })).toBeVisible();
  const climb = page.locator('.profile-flight').first(), before = (await climb.getAttribute('d'))!;
  const total = await totals.innerText();
  const metadata = page.locator('.route-navlog-heading [role="status"]');
  const provenance = (await metadata.getAttribute('title'))!.split(' · Departure ')[1]!;
  await page.evaluate(() => { window.windProbe.deferred = true; });
  await page.clock.fastForward(300_001);
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
  await page.evaluate(() => window.windProbe.calls.at(-1)!.reject('Forecast offline'));
  await expect(page.getByRole('button', { name: 'Retry winds', exact: true })).toBeVisible();
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refresh failed');
  await expect(climb).toHaveAttribute('d', before);
  await expect(totals).toHaveText(total, { useInnerText: true });
  expect((await metadata.getAttribute('title'))!.split(' · Departure ')[1]).toBe(provenance);
  await page.evaluate(() => { window.windProbe.wind = { eastKt: -20, northKt: 10 }; });
  await page.getByRole('button', { name: 'Retry winds', exact: true }).click();
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
  await expect(climb).toHaveAttribute('d', before);
  await page.evaluate(() => { window.windProbe.deferred = false; window.windProbe.calls.at(-1)!.resolve(); });
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  await expect(climb).not.toHaveAttribute('d', before);
  expect((await metadata.getAttribute('title'))!.split(' · Departure ')[1]).not.toBe(provenance);
  // A real altitude edit must invalidate the retained solution, including when
  // its replacement fails. Only unchanged flight inputs permit retention.
  await page.evaluate(() => { window.windProbe.deferred = true; });
  await page.getByLabel('Default cruise altitude ft MSL').fill('6500');
  await page.getByLabel('Default cruise altitude ft MSL').press('Enter');
  await expect(totals).toHaveAttribute('title', 'Loading winds · still-air estimate');
  await page.evaluate(() => window.windProbe.calls.at(-1)!.reject('Forecast offline'));
  await expect(totals).toHaveAttribute('title', 'Winds unavailable · still-air estimate');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
});

test('Retry winds bypasses a failed catalog backoff in the full app', async ({ page, request }) => {
  await request.post('/__test/reset');
  await request.post('/__test/awc-grids', { data: { products: [gridFixture('winds')] } });
  await seed(page, 6500);
  await page.clock.install({ time: WEATHER_NOW });
  let failing = true, checks = 0;
  await page.route('**/api/weather/grids/winds.json', route => {
    checks++;
    return failing ? route.fulfill({ status: 503, body: 'Unavailable' }) : route.continue();
  });
  await page.goto('/');
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Winds unavailable · still-air estimate');
  expect(checks).toBe(1);
  await page.getByRole('button', { name: 'Route actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Show NavLog', exact: true }).click();
  failing = false;
  // No clock advance: the shared thirty-second backoff is still active.
  await page.getByRole('button', { name: 'Retry winds', exact: true }).click();
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  expect(checks).toBe(2);
  await expect(page.getByRole('button', { name: 'Retry winds', exact: true })).toHaveCount(0);
});

test('AWC is optional: unloaded routes make no wind queries and revocation cancels active demand', async ({ page }) => {
  await open(page, { unloaded: true });
  const totals = page.getByLabel('Route totals');
  await expect(page.locator('.route-navlog-heading')).toContainText('No wind data');
  expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(0);
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.connection.activate(); });
  await expect.poll(() => page.evaluate(() => window.windProbe.calls.length)).toBe(1);
  await page.evaluate(() => window.windProbe.connection.deactivate());
  await expect(totals).toHaveAttribute('title', 'No wind data · still-air estimate');
  expect(await page.evaluate(() => window.windProbe.calls[0]!.signal.aborted)).toBe(true);
  await page.evaluate(() => { window.windProbe.calls[0]!.resolve(); window.windProbe.update(); });
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
  expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(1);
  await page.evaluate(() => { window.windProbe.deferred = false; window.windProbe.connection.activate(); });
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  await expect(page.locator('.navlog-wind').first()).toHaveAttribute('aria-label', /Tailwind: 20 kt/);
});

test('a hung wind query times out, ignores late completion and recovers through Retry winds', async ({ page }) => {
  await page.clock.install();
  await open(page);
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.update(); });
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
  const count = await page.evaluate(() => window.windProbe.calls.length);
  await page.evaluate(() => window.windProbe.republish());
  await page.clock.runFor(100);
  expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(count);
  expect(await page.evaluate(() => window.windProbe.calls.at(-1)!.signal.aborted)).toBe(false);
  await page.clock.fastForward(180_001);
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refresh failed');
  expect(await page.evaluate(count => window.windProbe.calls[count - 1]!.signal.aborted, count)).toBe(true);
  await page.evaluate(() => { window.windProbe.calls.at(-1)!.resolve(); window.windProbe.deferred = false; });
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refresh failed');
  await page.getByRole('button', { name: 'Retry winds', exact: true }).click();
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  expect(await page.evaluate(() => window.windProbe.retries)).toBe(1);
  await expect(page.getByRole('button', { name: 'Retry winds', exact: true })).toHaveCount(0);
});

test('forecast updates cannot extend the deadline for initial wind loading', async ({ page }) => {
  await page.clock.install();
  await open(page, { unloaded: true });
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.connection.activate(); });
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Loading winds · still-air estimate');
  for (let i = 0; i < 2; i++) {
    await page.clock.fastForward(60_000);
    await page.evaluate(() => window.windProbe.update());
    await page.clock.runFor(1);
    expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(1);
    expect(await page.evaluate(() => window.windProbe.calls[0]!.signal.aborted)).toBe(false);
  }
  await page.clock.fastForward(60_001);
  await expect(totals).toHaveAttribute('title', 'Winds unavailable · still-air estimate');
  expect(await page.evaluate(() => window.windProbe.calls.every(call => call.signal.aborted))).toBe(true);
  await page.evaluate(() => { window.windProbe.calls.forEach(call => call.resolve()); window.windProbe.update(); });
  await page.clock.runFor(1);
  await expect(totals).toHaveAttribute('title', 'Winds unavailable · still-air estimate');
  expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(1);
  await page.evaluate(() => { window.windProbe.deferred = false; });
  await page.getByRole('button', { name: 'Retry winds', exact: true }).click();
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
});

test('background updates let a healthy calculation finish and coalesce to one latest refresh', async ({ page }) => {
  await page.clock.install();
  await open(page);
  const totals = page.getByLabel('Route totals'), initial = await totals.innerText();
  const count = await page.evaluate(() => {
    const count = window.windProbe.calls.length;
    window.windProbe.deferred = true; window.windProbe.update(); return count;
  });
  await expect.poll(() => page.evaluate(() => window.windProbe.calls.length)).toBe(count + 1);
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.windProbe.update());
    await page.clock.runFor(100);
    expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(count + 1);
    expect(await page.evaluate(() => window.windProbe.calls.at(-1)!.signal.aborted)).toBe(false);
    await expect(totals).toHaveText(initial, { useInnerText: true });
    await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
  }
  await page.evaluate(() => { window.windProbe.deferred = false; window.windProbe.calls.at(-1)!.resolve(); });
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  // Two iterations per solution: the active one and exactly one queued refresh.
  expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(count + 4);
  expect(await page.evaluate(index => window.windProbe.calls[index]!.signal.aborted, count)).toBe(false);
  await page.clock.runFor(1000);
  expect(await page.evaluate(() => window.windProbe.calls.length)).toBe(count + 4);
});

test('one route summary remains visible after Fit on a phone and rows stay compact', async ({ browser }, info) => {
  const context = await browser.newContext({ baseURL: String(info.project.use.baseURL), hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await open(page);
  const totals = page.getByLabel('Route totals'), fit = page.getByRole('button', { name: 'Fit route on map', exact: true });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(totals).toBeVisible();
    const box = (await totals.boundingBox())!, fitBox = (await fit.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(fitBox.x + fitBox.width);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(Math.abs(box.y + box.height / 2 - fitBox.y - fitBox.height / 2)).toBeLessThan(1);
    expect(await page.locator('.route-navlog-row').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height))).toEqual([32, 32, 32]);
    expect(await page.locator('.route-navlog-panel').evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`wind-navlog-phone-${width}.png`) });
  }
  await context.close();
});
