import { test, expect, type Page } from '@playwright/test';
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
  await dialog.getByLabel('Crossing altitude ft MSL').fill('0');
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
  await page.getByRole('dialog').getByLabel('Crossing altitude ft MSL').fill('0');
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
  await page.getByRole('dialog').getByLabel('Crossing altitude ft MSL').fill('0');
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
